import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { RuleRunRow, RuleRevision, Instruction } from '../../db/src/rules-schema.js'
import { activeContext, type Context } from './context.js'
import { requireComment } from './comments.js'
import { Problem } from './errors.js'
import { issueVisible } from './permissions.js'
import { selectedIssues } from './search.js'
import { scheduleAt } from './rule-time.js'
import { codeFor } from './rule-actions.js'

export async function executionContext(tx: Tx, row: RuleRunRow, definition: RuleRevision) {
  const actor = await activeContext(tx, { tenant_id: row.tenant_id, user_id: row.actor_id, trace_id: row.id })
  if (actor.role === 'guest' || actor.role === 'customer') throw new Problem('FORBIDDEN')
  if (definition.trigger.event === 'schedule') actor.timezone = definition.trigger.time_zone
  if (row.event_id && definition.trigger.event === 'comment.created') {
    const event = await tx
      .selectFrom('outbox_events')
      .select('aggregate_id')
      .where('id', '=', row.event_id)
      .executeTakeFirstOrThrow()
    const comment = await requireComment(tx, actor, event.aggregate_id, false)
    if (comment.deleted_at) throw new Problem('NOT_FOUND')
  }
  return actor
}

// Resolve JQL once under the actor's current access. The snapshot contains
// only stable IDs, never a cached authorization or task contents.
async function snapshot(tx: Tx, actor: Context, row: RuleRunRow, definition: RuleRevision) {
  const { trigger } = definition
  if (trigger.event === 'schedule') {
    const query = await selectedIssues(tx, actor, trigger.jql, row.scheduled_at!.toISOString())
    await sql`insert into public.rule_targets(tenant_id,run_id,position,issue_id)
     select q.tenant_id,${row.id}::uuid,row_number() over(order by q.position),q.id
       from (${query}) q
       join public.rule_projects rp on rp.tenant_id=q.tenant_id and rp.project_id=q.project_id
        and rp.rule_id=${row.rule_id}::uuid and rp.revision=${row.revision}`.execute(tx)
  } else if (trigger.event === 'release.published') {
    await sql`insert into public.rule_targets(tenant_id,run_id,position,issue_id)
    select e.tenant_id,${row.id}::uuid,row_number() over(order by i.id),i.id
      from public.outbox_events e
      join public.release_snapshots rs on rs.tenant_id=e.tenant_id and rs.release_id=e.aggregate_id
      cross join lateral jsonb_array_elements(rs.items) item
      join public.issues i on i.tenant_id=e.tenant_id and i.id=(item->>'id')::uuid
      where e.id=${row.event_id}::uuid and i.project_id=${row.project_id}::uuid and ${issueVisible(actor)}`.execute(
      tx,
    )
  }
}

function first(definition: RuleRevision, issue_id: string | null): Instruction {
  return { node: definition.nodes[0]!.id, issue_id, root_id: issue_id }
}

export async function initializeRun(tx: Tx, actor: Context, row: RuleRunRow, definition: RuleRevision) {
  if (row.initialized) return
  if (['schedule', 'release.published'].includes(definition.trigger.event)) {
    await snapshot(tx, actor, row, definition)
  } else row.stack = [first(definition, row.issue_id)]
  row.initialized = true
}
export async function loadTarget(tx: Tx, row: RuleRunRow, definition: RuleRevision) {
  if (row.stack.length || !['schedule', 'release.published'].includes(definition.trigger.event)) return
  const next = await tx
    .selectFrom('rule_targets')
    .where('run_id', '=', row.id)
    .select(['issue_id', 'position'])
    .where('position', '>', row.target_position)
    .orderBy('position')
    .limit(1)
    .executeTakeFirst()
  if (next) {
    row.target_position = next.position
    row.stack = [first(definition, next.issue_id)]
  }
}

// Независимые правила продолжают работать, пока шаги HTTP и события
// подключений ждут возвращения модуля. Проверяется именно версия запуска.
export const availableRule = sql<boolean>`(public.module_enabled(r.tenant_id,'AUTOMATION') AND
  (public.module_enabled(r.tenant_id,'INTEGRATIONS') OR
   (v.trigger_event NOT IN ('webhook.received','delivery.received') AND
    NOT v.definition @> '{"nodes":[{"kind":"http"}]}'::jsonb)))`
export async function scheduleOne(tx: Tx, now: Date) {
  const rule = await tx
    .selectFrom('rules as r')
    .innerJoin('rule_versions as v', (j) =>
      j.onRef('v.rule_id', '=', 'r.id').onRef('v.revision', '=', 'r.revision'),
    )
    .selectAll('r')
    .select(['v.actor_id', 'v.definition'])
    .where('r.next_at', '<=', now)
    .where('r.state', '=', 'ENABLED')
    .where(availableRule)
    .where('v.trigger_event', '=', 'schedule')
    .orderBy('r.next_at')
    .orderBy('r.id')
    .limit(1)
    .forUpdate('r')
    .skipLocked()
    .executeTakeFirst()
  if (!rule || !rule.next_at || rule.definition.trigger.event !== 'schedule') return false
  const { trigger } = rule.definition
  const scheduled_at = scheduleAt(trigger, now, false)
  const missed_from = scheduled_at > rule.next_at ? rule.next_at : null
  await tx
    .updateTable('rules')
    .set({ next_at: scheduleAt(trigger, now, true) })
    .where('id', '=', rule.id)
    .execute()
  const run = await tx
    .insertInto('rule_runs')
    .values({
      id: randomUUID(),
      tenant_id: rule.tenant_id,
      rule_id: rule.id,
      revision: rule.revision,
      actor_id: rule.actor_id,
      initiator_id: null,
      ancestry: [rule.id],
      scheduled_at,
      missed_from,
      next_at: now,
    })
    .onConflict((c) => c.columns(['tenant_id', 'rule_id', 'revision', 'scheduled_at']).doNothing())
    .returningAll()
    .executeTakeFirst()
  if (!run) return true
  // Schedule marker and initial selection commit together. A revoked query
  // records a controlled failure without ever widening the selection.
  await sql`SAVEPOINT rule_selection`.execute(tx)
  try {
    const actor = await executionContext(tx, run, rule.definition)
    await initializeRun(tx, actor, run, rule.definition)
    await tx.updateTable('rule_runs').set({ initialized: true }).where('id', '=', run.id).execute()
    await sql`RELEASE SAVEPOINT rule_selection`.execute(tx)
  } catch (error) {
    const reason = codeFor(error)
    await sql`ROLLBACK TO SAVEPOINT rule_selection`.execute(tx)
    await tx
      .updateTable('rule_runs')
      .set({ state: 'FAILED', error_code: reason, finished_at: now })
      .where('id', '=', run.id)
      .execute()
  }
  return true
}
