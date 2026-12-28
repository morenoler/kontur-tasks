import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { IncidentRow } from '../../db/src/ops-incident-schema.js'
import type {
  IncidentActionInput,
  IncidentReview,
  IncidentUpdateInput,
} from '../../contracts/src/ops-incidents.js'
import type { Context } from './context.js'
import { checkVersion, Problem, invalid } from './errors.js'
import { requireOpsService } from './ops-services.js'
import { lockProject } from './issues.js'
import { requireIssue, canAssign } from './permissions.js'
import { createOpsIssue, transitionOpsIssue } from './ops-issues.js'
import { stopIncidentEscalation } from './ops-escalations.js'
import { changedAt } from './integrations.js'
import { emitEvent } from './events.js'
import { addIssueLink } from './links.js'
import { incidentView } from './ops-incident-read.js'
import { agentRequest } from './service-access.js'
import { replyAsAgent } from './service-replies.js'

export async function incidentAccess(tx: Tx, ctx: Context, id: string) {
  const d = await tx.selectFrom('incident_details').selectAll().where('id', '=', id).executeTakeFirst()
  if (!d) throw new Problem('NOT_FOUND')
  await requireOpsService(tx, ctx, d.service_id, 'respond')
  await requireIssue(tx, ctx, d.issue_id, 'incident.respond')
  return d
}

async function current(tx: Tx, ctx: Context, id: string, version: number) {
  const initial = await incidentAccess(tx, ctx, id)
  await lockProject(tx, ctx, initial.project_id, true)
  await tx
    .selectFrom('issues')
    .select('id')
    .where('id', '=', initial.issue_id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  const d = await tx
    .selectFrom('incident_details')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  await incidentAccess(tx, ctx, id)
  checkVersion(d.version, version)
  if (d.closed_at) throw new Problem('CONFLICT')
  return d
}

async function updated(
  tx: Tx,
  ctx: Context,
  d: IncidentRow,
  event: string,
  values: Partial<
    Pick<
      IncidentRow,
      | 'acknowledged_at'
      | 'acknowledged_by'
      | 'recovered_at'
      | 'closed_at'
      | 'timeline'
      | 'lessons'
      | 'no_actions_reason'
    >
  > = {},
) {
  const row = await tx
    .updateTable('incident_details')
    .set({ ...changedAt, ...values })
    .where('id', '=', d.id)
    .returning('version')
    .executeTakeFirstOrThrow()
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'incident',
    aggregate_id: d.id,
    aggregate_version: row.version,
    event_type: 'incident.' + event,
    correlation_id: ctx.trace_id,
    payload: { issue_id: d.issue_id, service_id: d.service_id },
  })
  return incidentView(tx, ctx, d.id)
}

async function checkReview(tx: Tx, d: IncidentRow) {
  if (d.severity > 'SEV2') return
  if (!d.timeline?.trim()) invalid('timeline', 'REQUIRED')
  if (!d.lessons?.trim()) invalid('lessons', 'REQUIRED')
  const action = await tx
    .selectFrom('incident_actions')
    .select('id')
    .where('incident_id', '=', d.id)
    .executeTakeFirst()
  if (!action && !d.no_actions_reason?.trim()) invalid('no_actions_reason', 'REQUIRED')
  if (action && d.no_actions_reason?.trim()) invalid('no_actions_reason', 'NOT_ALLOWED')
}
export async function advanceIncident(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number,
  command: 'ACK' | 'RECOVER' | 'CLOSE',
) {
  const d = await current(tx, ctx, id, version)
  if (command === 'CLOSE') await checkReview(tx, d)
  await transitionOpsIssue(tx, ctx, d.issue_id, command)
  const at = new Date()
  await stopIncidentEscalation(tx, d.id, at)
  if (command === 'ACK')
    return updated(tx, ctx, d, 'acknowledged', { acknowledged_at: at, acknowledged_by: ctx.user_id })
  if (command === 'RECOVER') return updated(tx, ctx, d, 'recovered', { recovered_at: at })
  return updated(tx, ctx, d, 'closed', { closed_at: at })
}
export async function incidentReview(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number,
  input: IncidentReview,
) {
  const d = await current(tx, ctx, id, version)
  if (
    input.no_actions_reason &&
    (await tx.selectFrom('incident_actions').select('id').where('incident_id', '=', id).executeTakeFirst())
  )
    invalid('no_actions_reason', 'NOT_ALLOWED')
  return updated(tx, ctx, d, 'reviewed', input)
}
export async function incidentAction(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number,
  input: IncidentActionInput,
) {
  const d = await current(tx, ctx, id, version)
  const { summary, owner_id, due_date } = input
  const exists = await tx
    .selectFrom('incident_actions')
    .select('id')
    .where('incident_id', '=', id)
    .where('owner_id', '=', owner_id)
    .where('due_date', '=', due_date)
    .where(
      sql<boolean>`lower(title COLLATE pg_catalog."pg_c_utf8")=lower(${summary}::text COLLATE pg_catalog."pg_c_utf8")`,
    )
    .executeTakeFirst()
  if (exists) return incidentView(tx, ctx, id)
  if (!(await canAssign(tx, ctx, d.project_id, owner_id))) invalid('owner_id', 'UNAVAILABLE')
  const task = await createOpsIssue(tx, ctx, d.project_id, 'BUG', summary, '', {
    assignee_id: owner_id,
    due_date,
  })
  await tx
    .insertInto('incident_actions')
    .values({
      tenant_id: ctx.tenant_id,
      author_id: ctx.user_id,
      incident_id: id,
      issue_id: task.id,
      project_id: d.project_id,
      title: summary,
      owner_id,
      due_date,
    })
    .execute()
  await addIssueLink(tx, ctx, task.id, { target_id: d.issue_id, kind: 'RELATES' }, task.version)
  return updated(tx, ctx, d, 'action_created', { no_actions_reason: null })
}

export async function linkRequest(tx: Tx, ctx: Context, id: string, version: number, request_id: string) {
  const d = await current(tx, ctx, id, version)
  const r = await agentRequest(tx, ctx, request_id)
  if (r.project_id !== d.project_id) invalid('request_id', 'PROJECT_MISMATCH')
  await requireIssue(tx, ctx, r.issue_id, 'issue.link')
  await requireIssue(tx, ctx, d.issue_id, 'issue.link')
  const added = await tx
    .insertInto('incident_requests')
    .values({
      tenant_id: ctx.tenant_id,
      project_id: d.project_id,
      incident_id: id,
      request_id,
      author_id: ctx.user_id,
    })
    .onConflict((c) => c.doNothing())
    .returning('id')
    .executeTakeFirst()
  if (!added) return incidentView(tx, ctx, id)
  return updated(tx, ctx, d, 'request_linked')
}

export async function publishImpact(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number,
  input: IncidentUpdateInput,
) {
  const d = await current(tx, ctx, id, version)
  if (!input.confirmed || !input.request_ids.length) invalid('request_ids', 'REQUIRED')
  const next = new Date(input.next_update_at)
  if (next.getTime() <= Date.now()) invalid('next_update_at', 'FUTURE_REQUIRED')
  const links = await tx
    .selectFrom('incident_requests')
    .select('request_id')
    .where('incident_id', '=', id)
    .where('request_id', 'in', input.request_ids)
    .orderBy('request_id')
    .execute()
  if (links.length !== input.request_ids.length) throw new Problem('NOT_FOUND')
  const tenant_id = ctx.tenant_id
  const row = await tx
    .insertInto('incident_updates')
    .values({
      tenant_id,
      incident_id: id,
      author_id: ctx.user_id,
      impact: input.impact,
      next_update_at: next,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  // Only the confirmed text crosses the boundary. Publish a distinct W2
  // comment into each selected request so the portal can recheck every reader.
  for (const { request_id } of links) {
    const r = await agentRequest(tx, ctx, request_id)
    const brand = await tx
      .selectFrom('service_brands')
      .select('locale')
      .where('id', '=', r.brand_id)
      .executeTakeFirstOrThrow()
    const label = brand.locale === 'en' ? 'Next update' : 'Следующее сообщение'
    const body = input.impact + '\n\n' + label + ' · ' + next.toISOString()
    const comment_id = await replyAsAgent(tx, ctx, request_id, {
      body,
      visibility: 'SHARED',
      attachment_ids: [],
    })
    await tx
      .insertInto('incident_publications')
      .values({ tenant_id, update_id: row.id, request_id, comment_id })
      .execute()
  }
  return updated(tx, ctx, d, 'impact_published')
}
