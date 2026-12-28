import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { PlanAllocation, PlanCapacity, PlanRelease, Scenario } from '../../contracts/src/plan-model.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { lockProject } from './issues.js'
import type { PlanState } from './plan-snapshots.js'
import { checkPeriods } from './plan-capacity.js'

export function allocationScope(state: PlanState) {
  return {
    plan: state.plan,
    users: new Set(state.options.users.map((u) => u.id)),
    issues: new Set(state.live.visible.keys()),
  }
}

export async function readResources(tx: Tx, state: PlanState) {
  const scenario = state.scenario.id
  const teams = new Map(state.options.teams.map((team) => [team.id, team.board_id]))
  const limits = await tx
    .selectFrom('plan_capacities')
    .where('scenario_id', '=', scenario)
    .select(['team_id', 'board_id', 'sprint_id', 'period_start', 'period_end', 'unit', 'capacity'])
    .orderBy('team_id')
    .orderBy('period_start')
    .execute()
  const capacities: PlanCapacity[] = limits
    .filter((r) => teams.get(r.team_id) === r.board_id)
    .map((r) => ({ ...r, capacity: Number(r.capacity) }))
  const { users, issues } = allocationScope(state)
  const entries = await tx
    .selectFrom('plan_allocations')
    .where('scenario_id', '=', scenario)
    .select(['user_id', 'week_start', 'issue_id', 'kind', 'seconds'])
    .orderBy('week_start')
    .orderBy('user_id')
    .orderBy('kind')
    .orderBy('issue_id')
    .orderBy('seconds')
    .execute()
  const allocations = entries.filter((a) => users.has(a.user_id) && (!a.issue_id || issues.has(a.issue_id)))
  const members = await tx
    .selectFrom('plan_releases as shared')
    .innerJoin('plan_release_members as member', 'member.plan_release_id', 'shared.id')
    .innerJoin('releases as local', 'local.id', 'member.release_id')
    .where('shared.scenario_id', '=', scenario)
    .select(['shared.id', 'shared.name', 'shared.target_date', 'member.release_id', 'local.project_id'])
    .orderBy('shared.name')
    .orderBy('shared.id')
    .orderBy('member.release_id')
    .execute()
  // Archived local releases are still readable inside their projects and
  // must be removable from a shared release. Only new links require activity.
  const allowed = new Set(
    members.filter((r) => state.plan.project_ids.includes(r.project_id)).map((r) => r.release_id),
  )
  const byId = new Map<string, Scenario['releases'][number]>()
  for (const { id, name, target_date, release_id } of members) {
    const row = byId.get(id) ?? { id, name, target_date, release_ids: [] as string[] }
    row.release_ids.push(release_id)
    byId.set(id, row)
  }
  const releases = [...byId.values()].filter((r) => r.release_ids.every((id) => allowed.has(id)))
  return {
    capacities,
    allocations,
    releases,
    partialLimits: limits.length !== capacities.length,
    partialEntries: entries.length !== allocations.length,
    partialReleases: byId.size !== releases.length,
  }
}
export async function saveLimits(tx: Tx, ctx: Context, state: PlanState, capacities: PlanCapacity[]) {
  if (!state.options.teams_enabled) throw new Problem('FEATURE_DISABLED')
  checkPeriods(state.plan, capacities, state.options)
  const scenario_id = state.scenario.id
  await tx.deleteFrom('plan_capacities').where('scenario_id', '=', scenario_id).execute()
  const rows = capacities.map((row) => ({
    ...row,
    tenant_id: ctx.tenant_id,
    scenario_id,
    sprint_id: row.sprint_id ?? null,
  }))
  if (rows.length) await tx.insertInto('plan_capacities').values(rows).execute()
}

export async function saveAllocations(
  tx: Tx,
  ctx: Context,
  scenario_id: string,
  allocations: PlanAllocation[],
) {
  await tx.deleteFrom('plan_allocations').where('scenario_id', '=', scenario_id).execute()
  const rows = allocations.map((row) => ({ ...row, tenant_id: ctx.tenant_id, scenario_id }))
  for (let i = 0; i < rows.length; i += 500)
    await tx
      .insertInto('plan_allocations')
      .values(rows.slice(i, i + 500))
      .execute()
}

// Local release dates and membership are never updated by a scenario.
// Lock projects in the order used by release publication and removal.
export async function saveReleases(tx: Tx, ctx: Context, state: PlanState, releases: PlanRelease[]) {
  const tenant_id = ctx.tenant_id,
    scenario_id = state.scenario.id
  const wanted = new Set(releases.flatMap((r) => r.release_ids))
  const allowed = new Map(state.options.releases.map((r) => [r.id, r.project_id]))
  const projects = new Set<string>()
  for (const id of wanted) {
    const project = allowed.get(id)
    if (!project || !state.plan.project_ids.includes(project)) invalid('releases', 'UNAVAILABLE')
    projects.add(project)
  }
  for (const id of [...projects].sort()) await lockProject(tx, ctx, id)
  const available = await tx
    .selectFrom('releases')
    .select('id')
    .where(sql<boolean>`id=any(${[...wanted]}::uuid[])`)
    .where('archived_at', 'is', null)
    .where('deleted_at', 'is', null)
    .orderBy('id')
    .forShare()
    .execute()
  if (available.length !== wanted.size) throw new Problem('CONFLICT')
  const existing = await tx
    .selectFrom('plan_releases')
    .select('id')
    .where('scenario_id', '=', scenario_id)
    .execute()
  const old = new Set(existing.map((r) => r.id))
  if (old.size)
    await tx
      .deleteFrom('plan_release_members')
      .where('plan_release_id', 'in', [...old])
      .execute()
  const links = []
  for (const { id, name, target_date, release_ids } of releases) {
    if (id && !old.delete(id)) invalid('releases', 'UNKNOWN_RELEASE')
    const ref = id
      ? await tx
          .updateTable('plan_releases')
          .set({ name, target_date, version: sql<string>`version+1`, updated_at: new Date() })
          .where('id', '=', id)
          .where('scenario_id', '=', scenario_id)
          .returning('id')
          .executeTakeFirstOrThrow()
      : await tx
          .insertInto('plan_releases')
          .values({ tenant_id, scenario_id, name, target_date })
          .returning('id')
          .executeTakeFirstOrThrow()
    for (const release_id of release_ids) links.push({ tenant_id, plan_release_id: ref.id, release_id })
  }
  if (old.size)
    await tx
      .deleteFrom('plan_releases')
      .where('id', 'in', [...old])
      .execute()
  for (let i = 0; i < links.length; i += 500)
    await tx
      .insertInto('plan_release_members')
      .values(links.slice(i, i + 500))
      .execute()
}
