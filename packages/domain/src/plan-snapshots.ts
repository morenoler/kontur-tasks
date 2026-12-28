import type { Tx } from '../../db/src/index.js'
import type { ChangeRecord, SnapshotItem, SnapshotRelations } from '../../db/src/plans-schema.js'
import type {
  PlanChange,
  PlanIssue,
  PlanOptions,
  PlanSource,
  PlanValues,
  PlanWarning,
} from '../../contracts/src/plan-model.js'
import type { Context } from './context.js'
import { planOptions, type ScenarioAccess } from './plan-access.js'
import { liveIssues, type LiveIssue, type LivePlan } from './plan-sources.js'
import { difference, valuesOf } from './plan-differences.js'
import type { PlanGraph, PlanningRow } from './plan-graph.js'
import { canonicalJson } from './pagination.js'
import { invalid, Problem } from './errors.js'

export type Base = {
  issue_id: string
  base_version: number
  points: number | null
  seconds: number | null
  dependencies: SnapshotRelations
  values: PlanValues
}
export type Proposal = { changes: Partial<PlanValues>; automatic: boolean }
export function liveBase(row: LiveIssue): Base {
  return {
    issue_id: row.issue_id,
    base_version: row.version,
    points: row.points,
    seconds: row.seconds,
    dependencies: row.dependencies,
    values: valuesOf({ ...row, included: true }),
  }
}
function fromSnapshot(row: SnapshotItem): Base {
  return {
    issue_id: row.issue_id,
    base_version: Number(row.base_version),
    points: row.points === null ? null : Number(row.points),
    seconds: row.seconds === null ? null : Number(row.seconds),
    dependencies: row.dependencies,
    values: valuesOf({ ...row, included: true }),
  }
}
export function freeze(live: LivePlan) {
  return new Map([...live.visible].map(([id, row]) => [id, liveBase(row)]))
}

export async function saveSnapshot(
  tx: Tx,
  ctx: Context,
  plan_id: string,
  sources: PlanSource[],
  snapshot_at: Date,
  base: Map<string, Base>,
) {
  const tenant_id = ctx.tenant_id
  const snapshot = await tx
    .insertInto('plan_snapshots')
    .values({ tenant_id, plan_id, sources: JSON.stringify(sources), snapshot_at })
    .returning('id')
    .executeTakeFirstOrThrow()
  const records = [...base.values()].map(
    ({ issue_id, base_version, values, points, seconds, dependencies }) => ({
      tenant_id,
      snapshot_id: snapshot.id,
      issue_id,
      base_version,
      start_date: values.start_date,
      due_date: values.due_date,
      points,
      seconds,
      team_id: values.team_id,
      initiative_id: values.initiative_id,
      dependencies,
    }),
  )
  for (let i = 0; i < records.length; i += 500)
    await tx
      .insertInto('plan_snapshot_items')
      .values(records.slice(i, i + 500))
      .execute()
  return { snapshot_id: snapshot.id, snapshot_at }
}

export async function writeDeltas(
  tx: Tx,
  ctx: Context,
  scenario_id: string,
  snapshot_id: string,
  base: Map<string, Base>,
  proposals: Map<string, Proposal>,
) {
  const rows = []
  for (const [issue_id, proposal] of proposals) {
    const item = base.get(issue_id)
    if (!item) continue
    const changes = difference(item.values, { ...item.values, ...proposal.changes })
    if (!Object.keys(changes).length) continue
    rows.push({
      tenant_id: ctx.tenant_id,
      scenario_id,
      snapshot_id,
      issue_id,
      base_version: item.base_version,
      base_values: item.values,
      changes,
      automatic: proposal.automatic,
    })
  }
  for (let i = 0; i < rows.length; i += 500)
    await tx
      .insertInto('plan_changes')
      .values(rows.slice(i, i + 500))
      .execute()
}

export async function readBase(tx: Tx, access: ScenarioAccess) {
  const snapshot = await tx
    .selectFrom('plan_snapshot_items')
    .selectAll()
    .where('snapshot_id', '=', access.scenario.snapshot_id)
    .orderBy('issue_id')
    .execute()
  const changes = await tx
    .selectFrom('plan_changes')
    .selectAll()
    .where('scenario_id', '=', access.scenario.id)
    .orderBy('issue_id')
    .execute()
  const base = new Map(snapshot.map((row) => [row.issue_id, fromSnapshot(row)]))
  const proposals = new Map<string, Proposal>(
    changes.map((row: ChangeRecord) => [row.issue_id, { changes: row.changes, automatic: row.automatic }]),
  )
  return { base, proposals }
}
export type PlanState = ScenarioAccess & {
  live: LivePlan
  options: PlanOptions
  base: Map<string, Base>
  proposals: Map<string, Proposal>
}

export async function stateFor(tx: Tx, ctx: Context, access: ScenarioAccess): Promise<PlanState> {
  const options = await planOptions(tx, ctx)
  const { base, proposals } = await readBase(tx, access)
  const live = await liveIssues(tx, ctx, [...base.keys()], access.plan.project_ids, options)
  return { ...access, options, base, proposals, live }
}
export function isStale(base: Base, current: LiveIssue) {
  return (
    base.base_version !== current.version ||
    base.values.initiative_id !== current.initiative_id ||
    canonicalJson(base.dependencies) !== canonicalJson(current.dependencies)
  )
}

export function preview(state: PlanState, skipped: PlanWarning[] = state.scenario.skipped) {
  const rows: PlanningRow[] = [],
    issues: PlanIssue[] = [],
    warnings: PlanWarning[] = []
  const projects = new Map(state.options.projects.map((p) => [p.id, p]))
  const initiatives = new Map(state.live.initiatives.map((a) => [a.id, a]))
  const teams = new Set(state.options.teams.map((t) => t.id))
  const hidden = (value: PlanValues): PlanValues => ({
    ...value,
    team_id: value.team_id && teams.has(value.team_id) ? value.team_id : null,
    initiative_id: value.initiative_id && initiatives.has(value.initiative_id) ? value.initiative_id : null,
  })
  const notScheduled = new Set(skipped.map((w) => w.issue_id))
  for (const [issue_id, live] of state.live.visible) {
    const base = state.base.get(issue_id)!
    const proposal = state.proposals.get(issue_id)
    const actual = liveBase(live).values
    const effective = hidden({ ...base.values, ...proposal?.changes })
    const stale = isStale(base, live)
    if (stale) warnings.push({ issue_id, code: 'STALE' })
    const can_edit = !!projects.get(live.project_id)?.can_edit
    const changed =
      actual.start_date !== effective.start_date ||
      actual.due_date !== effective.due_date ||
      actual.initiative_id !== effective.initiative_id
    const can_apply =
      state.plan.can_manage &&
      can_edit &&
      effective.included &&
      !stale &&
      changed &&
      !notScheduled.has(issue_id)
    const { key, project_id, summary, level, parent_id, done, priority, points, seconds, version } = live
    const { team_ids, sprint_ids, missing_after, missing_before, priority_order, ranks } = live.dependencies
    const issue = {
      issue_id,
      ...effective,
      key,
      project_id,
      summary,
      level,
      parent_id,
      done,
      priority,
      points,
      seconds,
      version,
      team_ids,
      base_version: base.base_version,
      base_values: hidden(base.values),
      current_values: actual,
      stale,
      can_edit,
      can_apply,
    }
    issues.push(issue)
    const rank = effective.team_id ? (ranks[effective.team_id] ?? null) : null
    rows.push({
      ...issue,
      rank,
      priority_order,
      sprint_ids,
      missing_before,
      missing_after,
      ...(!effective.included ? { start_date: live.start_date, due_date: live.due_date } : {}),
    })
  }
  const graph: PlanGraph = { rows, external: state.live.external, edges: state.live.edges }
  return { issues, graph, warnings }
}

export function patchIssues(state: PlanState, changes: PlanChange[]) {
  const seen = new Set<string>()
  const projects = new Map(state.options.projects.map((p) => [p.id, p]))
  const initiatives = new Map(state.live.initiatives.map((a) => [a.id, a.project_id]))
  for (const [index, entry] of changes.entries()) {
    const { issue_id, ...fields } = entry
    const prefix = 'changes.' + (index + 1)
    if (seen.has(issue_id)) invalid(prefix, 'DUPLICATE')
    seen.add(issue_id)
    const current = state.live.visible.get(issue_id)
    if (!current) throw new Problem('NOT_FOUND')
    const old = state.proposals.get(issue_id)
    const base = state.base.get(issue_id)!
    if (fields.team_id !== undefined) {
      if (!state.options.teams_enabled) throw new Problem('FEATURE_DISABLED')
      if (fields.team_id && !current.dependencies.team_ids.includes(fields.team_id))
        invalid(prefix + '.team_id', 'NOT_ON_TEAM_BOARD')
    }
    if (fields.initiative_id !== undefined) {
      if (current.level !== 1 || current.parent_id || fields.initiative_id === issue_id)
        invalid(prefix + '.initiative_id', 'EPIC_REQUIRED')
      for (const id of [current.portfolio_id, fields.initiative_id]) {
        if (!id) continue
        const project = initiatives.get(id)
        if (!project) throw new Problem('NOT_FOUND')
        if (!projects.get(project)?.can_manage) throw new Problem('FORBIDDEN')
      }
    }
    const value = { ...base.values, ...old?.changes, ...fields }
    if (value.start_date && value.due_date && value.start_date > value.due_date)
      invalid(prefix + '.due_date', 'BEFORE_START')
    const automatic = !!old?.automatic && fields.start_date === undefined && fields.due_date === undefined
    const delta = difference(base.values, value)
    if (Object.keys(delta).length) state.proposals.set(issue_id, { changes: delta, automatic })
    else state.proposals.delete(issue_id)
  }
}
