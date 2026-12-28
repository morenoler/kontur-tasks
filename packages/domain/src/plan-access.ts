import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { PlanRecord, ScenarioRecord } from '../../db/src/plans-schema.js'
import type { Plan, PlanOptions, PlanSource } from '../../contracts/src/plan-model.js'
import type { Context } from './context.js'
import { internalMember } from './teams.js'
import { hasFeature } from './features.js'
import { boardFilterVisible } from './board-source.js'
import { filterVisible } from './filter-access.js'
import { projectVisible, permissionsFor } from './permissions.js'
import { Problem } from './errors.js'
import { paging } from './members.js'

export async function planOptions(tx: Tx, ctx: Context): Promise<PlanOptions> {
  internalMember(ctx)
  const grants = await tx
    .selectFrom('projects as p')
    .innerJoin('project_access as pm', 'pm.project_id', 'p.id')
    .where('p.archived_at', 'is', null)
    .where('pm.user_id', '=', ctx.user_id)
    .where('p.tenant_id', '=', ctx.tenant_id)
    .select(['p.id', 'p.name', 'p.key', 'pm.role', 'pm.allows', 'pm.denies'])
    .orderBy('p.name')
    .orderBy('p.id')
    .execute()
  const projects = grants.map((row) => {
    const permissions = permissionsFor(row)
    return {
      id: row.id,
      name: row.name,
      key: row.key,
      can_manage: permissions.includes('plan.manage'),
      can_edit: permissions.includes('issue.edit'),
    }
  })
  const boards = await tx
    .selectFrom('boards as b')
    .innerJoin('projects as p', 'p.id', 'b.home_project_id')
    .where(projectVisible(ctx, 'p', true))
    .where(boardFilterVisible(ctx))
    .select(['b.id', 'b.name', 'b.kind', 'b.home_project_id', 'b.project_id', 'b.filter_id'])
    .orderBy('b.name')
    .orderBy('b.id')
    .execute()
  const filters = await tx
    .selectFrom('filters')
    .where(filterVisible(ctx))
    .select(['id', 'name'])
    .orderBy('name')
    .orderBy('id')
    .execute()
  const users = await tx
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .where('m.state', '=', 'ACTIVE')
    .where('u.state', '=', 'ACTIVE')
    .where('m.role', 'in', ['owner', 'admin', 'member'])
    .where(sql<boolean>`not (u.form_service or u.rule_service)`)
    .select(['u.id', 'u.name'])
    .orderBy('u.name')
    .orderBy('u.id')
    .execute()
  const releases = await tx
    .selectFrom('releases as r')
    .innerJoin('projects as p', 'p.id', 'r.project_id')
    .where(projectVisible(ctx, 'p', true))
    .where('r.deleted_at', 'is', null)
    .where('r.archived_at', 'is', null)
    .select(['r.id', 'r.name', 'r.project_id', 'r.target_date'])
    .orderBy('r.name')
    .orderBy('r.id')
    .execute()
  const teams_enabled = await hasFeature(tx, ctx, 'GOALS')
  const boardIds = boards.map((b) => b.id)
  const teams = teams_enabled
    ? await tx
        .selectFrom('teams')
        .where(sql<boolean>`(board_id is null or board_id=any(${boardIds}::uuid[]))`)
        .select(['id', 'name', 'board_id'])
        .orderBy('name')
        .orderBy('id')
        .execute()
    : []
  const dates = await tx
    .selectFrom('sprints')
    .where(sql<boolean>`board_id=any(${boardIds}::uuid[])`)
    .where('starts_at', 'is not', null)
    .where('ends_at', 'is not', null)
    .where('state', '!=', 'CLOSED')
    .select(['id', 'name', 'board_id', 'starts_at', 'ends_at'])
    .orderBy('starts_at')
    .orderBy('id')
    .execute()
  const sprints = dates.map((row) => ({
    ...row,
    starts_at: row.starts_at!.toISOString(),
    ends_at: row.ends_at!.toISOString(),
  }))
  return { projects, boards, filters, users, releases, teams_enabled, teams, sprints }
}

// All source ACLs are live, even on a replay. Being an organization
// administrator, creating the plan or joining a team gives no plan.manage.
export function visiblePlans(tx: Tx, ctx: Context) {
  internalMember(ctx)
  return tx
    .selectFrom('plans as pl')
    .selectAll('pl')
    .where('pl.tenant_id', '=', ctx.tenant_id)
    .where(
      sql<boolean>`exists(select from public.plan_projects x where x.plan_id=pl.id)
      and not exists(select from public.plan_projects x join public.projects p on p.id=x.project_id
        where x.plan_id=pl.id and not ${projectVisible(ctx, 'p', true)})
      and not exists(select from public.plan_sources s where s.plan_id=pl.id and (
        (s.source_type='FILTER' and not exists(select from public.filters saved where saved.id=s.source_id and ${filterVisible(ctx, 'saved')}))
        or (s.source_type='BOARD' and not exists(select from public.boards b where b.id=s.source_id and ${boardFilterVisible(ctx)}))))`,
    )
    .select([
      sql<
        string[]
      >`array(select project_id from public.plan_projects x where x.plan_id=pl.id order by project_id)`.as(
        'project_ids',
      ),
      sql<boolean>`not exists(select from public.plan_projects x join public.project_access pm on pm.project_id=x.project_id
        where x.plan_id=pl.id and pm.user_id=${ctx.user_id}::uuid
          and (pm.role='guest' or not ('plan.manage'=any(pm.allows)) or 'plan.manage'=any(pm.denies)))`.as(
        'can_manage',
      ),
    ])
}

export type PlanAccess = PlanRecord & { project_ids: string[]; can_manage: boolean }
export type ScenarioAccess = { plan: PlanAccess; scenario: ScenarioRecord }
export async function accessPlan(
  tx: Tx,
  ctx: Context,
  id: string,
  write = false,
  lock = false,
): Promise<PlanAccess> {
  const query = visiblePlans(tx, ctx).where('pl.id', '=', id)
  const row = await (lock ? query.forUpdate('pl') : query).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (write && !row.can_manage) throw new Problem('FORBIDDEN')
  return row
}
export async function accessScenario(
  tx: Tx,
  ctx: Context,
  id: string,
  write = false,
  lock = false,
): Promise<ScenarioAccess> {
  internalMember(ctx)
  const query = tx.selectFrom('plan_scenarios').selectAll().where('id', '=', id)
  const scenario = await (lock ? query.forUpdate() : query).executeTakeFirst()
  if (!scenario) throw new Problem('NOT_FOUND')
  const plan = await accessPlan(tx, ctx, scenario.plan_id, write)
  return { plan, scenario }
}

export async function sourcesOf(tx: Tx, id: string): Promise<PlanSource[]> {
  return tx
    .selectFrom('plan_sources')
    .select(['source_type', 'source_id'])
    .where('plan_id', '=', id)
    .orderBy('source_type')
    .orderBy('source_id')
    .execute()
}
export async function getPlan(tx: Tx, ctx: Context, id: string): Promise<Plan> {
  const row = await accessPlan(tx, ctx, id)
  const [detail] = await cards(tx, [row])
  return detail!
}
async function cards(tx: Tx, plans: PlanAccess[]): Promise<Plan[]> {
  if (!plans.length) return []
  const ids = plans.map((p) => p.id)
  const sources = await tx
    .selectFrom('plan_sources')
    .select(['plan_id', 'source_type', 'source_id'])
    .where('plan_id', 'in', ids)
    .orderBy('source_type')
    .orderBy('source_id')
    .execute()
  const scenarios = await tx
    .selectFrom('plan_scenarios')
    .select(['plan_id', 'id', 'name', 'version', 'snapshot_at'])
    .where('plan_id', 'in', ids)
    .orderBy('created_at')
    .orderBy('id')
    .execute()
  return plans.map(({ id, name, version, start_date, end_date, timezone, can_manage, project_ids }) => ({
    id,
    name,
    version: Number(version),
    start_date,
    end_date,
    timezone,
    can_manage,
    project_ids,
    sources: sources
      .filter((row) => row.plan_id === id)
      .map(({ source_type, source_id }) => ({ source_type, source_id })),
    scenarios: scenarios
      .filter((row) => row.plan_id === id)
      .map(({ id, name, version, snapshot_at }) => ({
        id,
        name,
        version: Number(version),
        snapshot_at: snapshot_at.toISOString(),
      })),
  }))
}
export async function listPlans(
  tx: Tx,
  ctx: Context,
  secret: string,
  query: { cursor?: string; limit?: number },
) {
  const page = paging(ctx, secret, 'plans', query)
  const last = page.position<{ id: string }>()
  let rows = visiblePlans(tx, ctx)
  if (last) rows = rows.where('pl.id', '>', last.id)
  const result = await rows
    .orderBy('pl.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(await cards(tx, result), ({ id }) => ({ id }))
}
