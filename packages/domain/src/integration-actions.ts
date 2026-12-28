import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import type { Tx } from '../../db/src/index.js'
import { maxHookBytes } from '../../contracts/src/integrations.js'
import { audit } from './audit.js'
import { activeContext, requireManager, type Context } from './context.js'
import { Problem } from './errors.js'
import { emitEvent } from './events.js'
import { activeConnection, changedAt, checkScope } from './integrations.js'
import { canonicalJson } from './pagination.js'
import { requireIssue, requireProject } from './permissions.js'

type Common = { connection_id: string; project_id: string; issue_id?: string; body: Record<string, unknown> }
type RuleAction = Common & { action_id: string }
type HookAction = Common & { subscription_id: string; source_event_id: string }
type Action = RuleAction | HookAction

export async function validateHttpAction(
  tx: Tx,
  actor: Context,
  connectionId: string,
  projectId: string,
  issueId?: string,
): Promise<void> {
  const service = await activeConnection(tx, connectionId, 'send')
  if (!service.endpoint_origin) throw new Problem('FORBIDDEN')
  checkScope(service, projectId)
  if ((await requireProject(tx, actor, projectId)).archived_at) throw new Problem('CONFLICT')
  const owner = await activeContext(tx, {
    tenant_id: actor.tenant_id,
    user_id: service.owner_id,
    trace_id: actor.trace_id,
  })
  requireManager(owner)
  await requireProject(tx, owner, projectId)
  if (issueId) {
    const target = await requireIssue(tx, actor, issueId)
    if (target.archived_at || target.project_id !== projectId) throw new Problem('NOT_FOUND')
    await requireIssue(tx, owner, issueId)
  }
}

async function submit(tx: Tx, ctx: Context, input: Action) {
  const tenant_id = ctx.tenant_id
  if (Buffer.byteLength(JSON.stringify(input.body)) > maxHookBytes) throw new Problem('PAYLOAD_TOO_LARGE')
  const id = randomUUID()
  const event = await emitEvent(
    tx,
    {
      tenant_id,
      actor_id: ctx.user_id,
      aggregate_type: 'integration_dispatch',
      aggregate_id: id,
      aggregate_version: 1,
      event_type: 'hook.send',
      correlation_id: ctx.trace_id,
      causation_id: 'source_event_id' in input ? input.source_event_id : null,
    },
    ['webhook-send'],
  )
  const task = await tx
    .selectFrom('deliveries')
    .select('id')
    .where('event_id', '=', event)
    .where('consumer', '=', 'webhook-send')
    .executeTakeFirstOrThrow()
  await tx
    .insertInto('integration_dispatches')
    .values({
      id,
      tenant_id,
      connection_id: input.connection_id,
      delivery_id: task.id,
      project_id: input.project_id,
      issue_id: input.issue_id ?? null,
      subject_id: ctx.user_id,
      body: input.body,
      subscription_id: 'subscription_id' in input ? input.subscription_id : null,
      action_id: 'action_id' in input ? input.action_id : null,
      source_event_id: 'source_event_id' in input ? input.source_event_id : null,
    })
    .execute()
  return { delivery_id: task.id }
}

export async function enqueueSubscription(tx: Tx, ctx: Context, input: HookAction) {
  await validateHttpAction(tx, ctx, input.connection_id, input.project_id, input.issue_id)
  return submit(tx, ctx, input)
}
export async function enqueueHttpAction(tx: Tx, ctx: Context, input: RuleAction) {
  await validateHttpAction(tx, ctx, input.connection_id, input.project_id, input.issue_id)
  await sql`SELECT pg_advisory_xact_lock(hashtextextended('rule-dispatch:'||${ctx.tenant_id}::text||${input.action_id}::text,0))`.execute(
    tx,
  )
  const prior = await tx
    .selectFrom('integration_dispatches')
    .selectAll()
    .where('action_id', '=', input.action_id)
    .executeTakeFirst()
  if (!prior) return submit(tx, ctx, input)
  if (
    prior.subject_id !== ctx.user_id ||
    prior.project_id !== input.project_id ||
    prior.issue_id !== (input.issue_id ?? null) ||
    prior.connection_id !== input.connection_id ||
    canonicalJson(prior.body) !== canonicalJson(input.body)
  )
    throw new Problem('KEY_REUSED')
  // UNKNOWN requires an explicit reconciliation by an operator. A rule retry
  // may only resume a failed, positively unacknowledged delivery.
  const reset = await tx
    .updateTable('deliveries')
    .set({
      ...changedAt,
      state: 'PENDING',
      attempt: 0,
      next_at: sql<Date>`clock_timestamp()`,
      error_code: null,
    })
    .where('id', '=', prior.delivery_id)
    .where('state', '=', 'FAILED')
    .returning('id')
    .executeTakeFirst()
  if (reset)
    await audit(tx, ctx, { target_type: 'delivery', target_id: reset.id, action: 'rule.delivery.retry' })
  return { delivery_id: prior.delivery_id }
}
export async function httpActionStatus(tx: Tx, ctx: Context, deliveryId: string) {
  const row = await tx
    .selectFrom('integration_dispatches as r')
    .innerJoin('deliveries as d', 'd.id', 'r.delivery_id')
    .select(['d.state', 'd.error_code', 'r.connection_id', 'r.project_id', 'r.issue_id'])
    .where('d.id', '=', deliveryId)
    .where('r.subject_id', '=', ctx.user_id)
    .where('r.action_id', 'is not', null)
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (row.issue_id) await requireIssue(tx, ctx, row.issue_id)
  else await requireProject(tx, ctx, row.project_id)
  const state = row.state === 'PROCESSING' ? ('PENDING' as const) : row.state
  return { state, error_code: row.error_code }
}
