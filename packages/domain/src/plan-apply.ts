import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ApplyInput, ApplyPreview, ApplyResult, PlanIssue } from '../../contracts/src/plan-model.js'
import type { Context } from './context.js'
import { Problem, invalid } from './errors.js'
import { lockProject, prepareEdit, recordIssueChange } from './issues.js'
import { issueVisible, requireIssue, requireProject } from './permissions.js'
import { advance, editScenario, rejectCycle } from './plan-commands.js'
import { liveBase, preview, type PlanState } from './plan-snapshots.js'
import { dependencyStatus, dependencyClosure, type PlanGraph } from './plan-graph.js'

async function lockResult(tx: Tx, ctx: Context, state: PlanState) {
  const ids = [...state.live.visible.keys(), ...state.live.external.map((r) => r.issue_id)]
  const scope = sql<boolean>`i.id=any(${ids}::uuid[])`
  const refs = await tx
    .selectFrom('issues as i')
    .where(issueVisible(ctx))
    .where(scope)
    .select('i.project_id')
    .distinct()
    .execute()
  const projects = new Set([...state.plan.project_ids, ...refs.map((r) => r.project_id)])
  for (const id of [...projects].sort()) await lockProject(tx, ctx, id)
  await tx
    .selectFrom('issues as i')
    .where(issueVisible(ctx))
    .where(scope)
    .select('i.id')
    .orderBy('i.id')
    .forUpdate('i')
    .execute()
}

function checkResult(graph: PlanGraph, issues: PlanIssue[], ids: string[]) {
  const selected = new Set(ids)
  const affected = dependencyClosure(graph.edges, ids)
  const stale = issues.filter((r) => affected.has(r.issue_id) && r.stale)
  if (stale.length)
    throw new Problem(
      'STALE_VERSION',
      stale.map((r) => ({
        field: 'issues.' + r.issue_id,
        code: 'RECALCULATE',
        expected: String(r.base_version),
        message: String(r.version),
      })),
    )
  // Pending scenario rows are not writes. A partial application must work
  // with the actual current dates of *every* unselected issue.
  const actual = new Map(issues.map((r) => [r.issue_id, r.current_values]))
  const rows = graph.rows.map((r) => (selected.has(r.issue_id) ? r : { ...r, ...actual.get(r.issue_id)! }))
  const status = dependencyStatus({ ...graph, rows })
  rejectCycle(status.cycle)
  const failures = status.warnings.filter(
    (w) => w.code === 'DEPENDENCY_VIOLATION' || (w.issue_id && affected.has(w.issue_id)),
  )
  if (failures.length)
    throw new Problem(
      'CONFLICT',
      failures.map((w) => ({
        field: 'issues.' + w.issue_id,
        code: w.code,
        message: w.related_id,
      })),
    )
}

async function prepareRow(tx: Tx, ctx: Context, state: PlanState, item: PlanIssue) {
  const { issue_id: id, base_version, start_date, due_date, initiative_id } = item
  const prior = state.live.visible.get(id)!
  const proposed = state.proposals.get(id)?.changes.initiative_id
  if (proposed !== undefined && proposed !== initiative_id) throw new Problem('NOT_FOUND')
  const changedParent = initiative_id !== prior.initiative_id
  if (changedParent) {
    if (item.level !== 1 || prior.parent_id) invalid('initiative_id', 'EPIC_REQUIRED')
    for (const parent of [prior.portfolio_id, initiative_id]) {
      if (!parent) continue
      const initiative = state.live.initiatives.find((a) => a.id === parent)
      if (!initiative) throw new Problem('NOT_FOUND')
      await requireProject(tx, ctx, initiative.project_id, 'plan.manage')
    }
  }
  // The standard W1 edit validator rechecks the issue lock, field policy,
  // dates, and optimistic version. A simultaneous date and portfolio change
  // produces one new issue version and one outbox event.
  const { before, after } = await prepareEdit(tx, ctx, id, { start_date, due_date }, base_version)
  return { before, after, changedParent }
}

async function applyRow(tx: Tx, ctx: Context, state: PlanState, item: PlanIssue) {
  const { issue_id: id, start_date, due_date, initiative_id } = item
  const prior = state.live.visible.get(id)!
  const { before, after, changedParent } = await prepareRow(tx, ctx, state, item)
  if (changedParent) {
    await tx.deleteFrom('portfolio_parents').where('issue_id', '=', id).execute()
    if (initiative_id)
      await tx
        .insertInto('portfolio_parents')
        .values({ tenant_id: ctx.tenant_id, issue_id: id, parent_id: initiative_id })
        .execute()
    // History and integration payloads must not carry a cross-project ID.
    before.portfolio_parent = !!prior.portfolio_id
    after.portfolio_parent = !!initiative_id
  }
  const row = await tx
    .updateTable('issues')
    .where('id', '=', id)
    .set({ start_date, due_date, version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  await recordIssueChange(tx, ctx, row, 'issue.updated', before, after, { fields: Object.keys(after) })
  const version = Number(row.version)
  prior.version = version
  prior.start_date = start_date
  prior.due_date = due_date
  prior.initiative_id = initiative_id
  state.base.set(id, liveBase(prior))
  const proposal = state.proposals.get(id)
  if (proposal) {
    const { team_id, included } = proposal.changes
    proposal.changes = {
      ...(team_id !== undefined ? { team_id } : {}),
      ...(included !== undefined ? { included } : {}),
    }
    proposal.automatic = false
  }
  return { issue_id: id, version }
}

async function checkSelection(tx: Tx, ctx: Context, id: string, input: ApplyInput, version?: number) {
  const prior = await editScenario(tx, ctx, id, version)
  await lockResult(tx, ctx, prior)
  const state = await editScenario(tx, ctx, id, version)
  const { issues, graph } = preview(state)
  const visible = new Map(issues.map((row) => [row.issue_id, row]))
  const ids = [...input.issue_ids].sort()
  for (const issue of ids) {
    const item = visible.get(issue)
    if (!item) throw new Problem('NOT_FOUND')
    await requireIssue(tx, ctx, issue, 'issue.edit')
  }
  checkResult(graph, issues, ids)
  if (ids.some((id) => !visible.get(id)!.can_apply)) invalid('issue_ids', 'NO_APPLICABLE_CHANGES')
  return { state, ids, visible }
}

// The preview is not a reservation. Publication acquires fresh locks and
// reruns these checks, even when the client has just reviewed this version.
export async function previewApply(
  tx: Tx,
  ctx: Context,
  id: string,
  input: ApplyInput,
  version?: number,
): Promise<ApplyPreview> {
  const { state, ids, visible } = await checkSelection(tx, ctx, id, input, version)
  const changes: ApplyPreview['changes'] = []
  for (const issue_id of ids) {
    const item = visible.get(issue_id)!
    const { after, changedParent } = await prepareRow(tx, ctx, state, item)
    const fields: ApplyPreview['changes'][number]['fields'] = []
    if (Object.hasOwn(after, 'start_date')) fields.push('start_date')
    if (Object.hasOwn(after, 'due_date')) fields.push('due_date')
    if (changedParent) fields.push('initiative_id')
    changes.push({ issue_id, version: item.version, fields })
  }
  return { version: Number(state.scenario.version), changes }
}
export async function applyScenario(
  tx: Tx,
  ctx: Context,
  id: string,
  input: ApplyInput,
  version?: number,
): Promise<ApplyResult> {
  const { state, ids, visible } = await checkSelection(tx, ctx, id, input, version)
  const applied: ApplyResult['applied'] = []
  for (const issue of ids) applied.push(await applyRow(tx, ctx, state, visible.get(issue)!))

  // Rebase just the selected rows and their date references. Preserve any
  // independent stale versions for the next preview instead of accepting them.
  const published = new Set(ids)
  for (const row of state.base.values()) {
    for (const link of row.dependencies.before)
      if (published.has(link.issue_id)) {
        const actual = state.live.visible.get(link.issue_id)!
        link.due_date = actual.due_date
        link.version = actual.version
      }
    for (const link of row.dependencies.after)
      if (published.has(link.issue_id)) {
        const actual = state.live.visible.get(link.issue_id)!
        link.start_date = actual.start_date
        link.version = actual.version
      }
  }
  const next = await advance(tx, ctx, state, 'applied', { refresh: new Date() })
  return { version: Number(next.scenario.version), applied }
}
