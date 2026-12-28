import type { Tx } from '../../db/src/index.js'
import type { ProblemEdit, ProblemInput } from '../../contracts/src/ops-incidents.js'
import type { Context } from './context.js'
import { checkVersion, Problem, invalid } from './errors.js'
import { requireOpsService } from './ops-services.js'
import { lockProject } from './issues.js'
import { issueVisible, requireIssue } from './permissions.js'
import { createOpsIssue, transitionOpsIssue } from './ops-issues.js'
import { changedAt } from './integrations.js'
import { emitEvent } from './events.js'
import { problemView } from './ops-incident-read.js'

async function saveLinks(tx: Tx, ctx: Context, problem_id: string, service_id: string, ids: string[]) {
  const tenant_id = ctx.tenant_id
  const allowed = tx
    .selectFrom('incident_details as d')
    .innerJoin('issues as i', 'i.id', 'd.issue_id')
    .where('d.service_id', '=', service_id)
    .where(issueVisible(ctx))
    .select('d.id')
  // A responder who cannot see a related incident must not silently unlink it
  // when editing the root cause based on their filtered representation.
  await tx
    .deleteFrom('problem_incidents')
    .where('problem_id', '=', problem_id)
    .where('incident_id', 'in', allowed)
    .$if(ids.length > 0, (q) => q.where('incident_id', 'not in', ids))
    .execute()
  if (!ids.length) return
  const found = await allowed.where('d.id', 'in', ids).execute()
  if (found.length !== ids.length) throw new Problem('NOT_FOUND')
  await tx
    .insertInto('problem_incidents')
    .values(found.map((i) => ({ tenant_id, service_id, problem_id, incident_id: i.id })))
    .onConflict((c) => c.doNothing())
    .execute()
}

async function announce(
  tx: Tx,
  ctx: Context,
  p: { id: string; issue_id: string; version: string },
  event: string,
) {
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'problem',
    aggregate_id: p.id,
    aggregate_version: p.version,
    event_type: 'problem.' + event,
    correlation_id: ctx.trace_id,
    payload: { issue_id: p.issue_id },
  })
  return problemView(tx, ctx, p.id)
}
export async function createProblem(tx: Tx, ctx: Context, input: ProblemInput) {
  const { service_id, summary, root_cause, workaround, incident_ids } = input
  const { project_id } = await requireOpsService(tx, ctx, service_id, 'respond')
  const issue = await createOpsIssue(tx, ctx, project_id, 'PROBLEM', summary, '')
  const p = await tx
    .insertInto('problem_details')
    .values({ tenant_id: ctx.tenant_id, issue_id: issue.id, project_id, service_id, root_cause, workaround })
    .returningAll()
    .executeTakeFirstOrThrow()
  await saveLinks(tx, ctx, p.id, service_id, incident_ids)
  return announce(tx, ctx, p, 'created')
}
export async function problemAccess(tx: Tx, ctx: Context, id: string) {
  const p = await tx.selectFrom('problem_details').selectAll().where('id', '=', id).executeTakeFirst()
  if (!p) throw new Problem('NOT_FOUND')
  await requireOpsService(tx, ctx, p.service_id, 'respond')
  await requireIssue(tx, ctx, p.issue_id, 'incident.respond')
  return p
}
export async function editProblem(tx: Tx, ctx: Context, id: string, version: number, input?: ProblemEdit) {
  const initial = await problemAccess(tx, ctx, id)
  await lockProject(tx, ctx, initial.project_id, true)
  const p = await problemAccess(tx, ctx, id)
  checkVersion(p.version, version)
  if (p.closed_at) throw new Problem('CONFLICT')
  if (input) {
    await saveLinks(tx, ctx, id, p.service_id, input.incident_ids)
  } else {
    if (!p.root_cause || !p.workaround) invalid('root_cause', 'INCOMPLETE')
    await transitionOpsIssue(tx, ctx, p.issue_id, 'SOLVE')
  }
  const next = await tx
    .updateTable('problem_details')
    .set({
      ...changedAt,
      ...(input ? { root_cause: input.root_cause, workaround: input.workaround } : { closed_at: new Date() }),
    })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  return announce(tx, ctx, next, input ? 'edited' : 'closed')
}
