import { validateApprovals } from './approval-rules.js'
import { validateScreens } from './workflow-fields.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { issueVisible } from './permissions.js'
import type { Status } from '../../contracts/src/types.js'
import type { WorkflowGraph, WorkflowDraft, Validation } from '../../contracts/src/workflows.js'
import { activeGraph, availableStatuses, type Scope } from './workflow-model.js'

function closure(start: string[], edges: Map<string, string[]>) {
  const seen = new Set(start)
  for (const item of seen) for (const next of edges.get(item) ?? []) seen.add(next)
  return seen
}

// Validate references before reachability. A disconnected island with a
// completion of its own is still unreachable from the start state.
export function inspectGraph(
  draft: WorkflowDraft,
  before: WorkflowGraph,
  catalog: Status[],
  resolutions: Set<string>,
) {
  const errors: Validation['errors'] = []
  const error = (field: string, code: string) => errors.push({ field, code })
  const statuses = new Map(catalog.map((s) => [s.id, s.category]))
  const { states, transitions } = draft.graph
  const ids = new Set<string>()
  const initial = states.filter((s) => s.initial)
  const done: string[] = []
  const next = new Map<string, string[]>(),
    prev = new Map<string, string[]>()
  if (initial.length !== 1) error('states', 'ONE_INITIAL')
  for (const [i, state] of states.entries()) {
    const id = state.status_id,
      category = statuses.get(id),
      path = 'states.' + i
    if (ids.has(id)) error(path, 'DUPLICATE')
    ids.add(id)
    if (!category) error(path, 'UNAVAILABLE')
    if ((state.column === 'DONE') !== (category === 'DONE')) error(path + '.column', 'FINAL_COLUMN')
    if (category === 'DONE') {
      done.push(id)
      if (state.initial) error(path + '.initial', 'INITIAL_DONE')
    }
    next.set(id, [])
    prev.set(id, [])
  }
  const codes = new Set<string>()
  for (const [i, arc] of transitions.entries()) {
    const from = arc.from_status_id,
      to = arc.to_status_id,
      path = 'transitions.' + i
    if (!ids.has(from) || !ids.has(to)) {
      error(path, 'UNKNOWN_STATE')
      continue
    }
    if (codes.has(from + arc.code)) error(path + '.code', 'DUPLICATE')
    codes.add(from + arc.code)
    next.get(from)!.push(to)
    prev.get(to)!.push(from)
    const resolving = statuses.get(from) !== 'DONE' && statuses.get(to) === 'DONE'
    if (resolving && (!arc.form.resolution_id?.required || !resolutions.size))
      error(path + '.form', 'RESOLUTION_REQUIRED')
    if (!resolving && arc.form.resolution_id?.required) error(path + '.form', 'RESOLUTION_FORBIDDEN')
  }
  const reached = closure(
    initial.map((s) => s.status_id),
    next,
  )
  const completes = closure(done, prev)
  if (!done.length) error('states', 'NO_COMPLETION')
  for (const [i, s] of states.entries()) {
    if (!reached.has(s.status_id)) error('states.' + i, 'UNREACHABLE')
    if (!completes.has(s.status_id)) error('states.' + i, 'NO_COMPLETION')
  }
  const removed = new Set(before.states.map((s) => s.status_id).filter((id) => !ids.has(id)))
  for (const [i, r] of draft.replacements.entries()) {
    const path = 'replacements.' + i
    if (!removed.delete(r.from_status_id) || !ids.has(r.to_status_id)) error(path, 'INVALID_REPLACEMENT')
    const entersDone = statuses.get(r.from_status_id) !== 'DONE' && statuses.get(r.to_status_id) === 'DONE'
    if (entersDone && (!r.resolution_id || !resolutions.has(r.resolution_id)))
      error(path, 'RESOLUTION_REQUIRED')
    if (!entersDone && r.resolution_id) error(path, 'RESOLUTION_FORBIDDEN')
  }
  return { errors, missing: [...removed] }
}

export async function validateGraph(
  tx: Tx,
  ctx: Context,
  scope: Scope,
  draft: WorkflowDraft,
): Promise<Validation> {
  const before = await activeGraph(tx, scope)
  const resolutions = await tx.selectFrom('resolutions').select('id').where('active', '=', true).execute()
  const { errors, missing } = inspectGraph(
    draft,
    before,
    await availableStatuses(tx),
    new Set(resolutions.map((r) => r.id)),
  )
  await validateScreens(tx, ctx, scope, draft.graph, errors)
  await validateApprovals(tx, scope, before, draft.graph, new Set(resolutions.map((r) => r.id)), errors)
  const used = await tx
    .selectFrom('issues as i')
    .where('i.project_id', 'in', scope.targets)
    .where('i.workflow_version_id', '=', scope.workflow_version_id)
    .where(issueVisible(ctx))
    .select(['i.status_id', sql<number>`count(*)::int`.as('count')])
    .groupBy('i.status_id')
    .execute()
  const byId = new Map(used.map((r) => [r.status_id, r.count]))
  const counts = before.states.map(({ status_id }) => ({ status_id, count: byId.get(status_id) ?? 0 }))
  return {
    version: draft.version,
    valid: !errors.length && !missing.length,
    projects: scope.projects,
    errors,
    missing,
    counts,
  }
}
