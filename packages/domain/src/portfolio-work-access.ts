import { ordinaryStatus, ordinaryType } from '../../contracts/src/ops-options.js'
import type { Tx } from '../../db/src/index.js'
import type { Plan } from '../../db/src/batch-schema.js'
import type { WorkAnalysis, WorkRow } from '../../contracts/src/portfolio-work.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { requireOrganizationAction } from './organization-policy.js'
import { requireProject } from './permissions.js'
import { planOptions } from './plan-access.js'
import { getProject } from './projects.js'
import { requirePortfolio } from './portfolio-programs.js'

export async function authorizeWork(tx: Tx, ctx: Context, project: string) {
  await requirePortfolio(tx, ctx)
  await requireOrganizationAction(tx, ctx, 'bulk.use')
  await requireProject(tx, ctx, project, 'plan.manage')
}
export async function checkWorkPlan(tx: Tx, ctx: Context, plan: Plan) {
  await authorizeWork(tx, ctx, String(plan.parameters.destination))
  if (
    plan.actor_id !== ctx.user_id ||
    plan.operation !== 'IMPORT' ||
    plan.access_revision !== ctx.access_revision
  )
    throw new Problem('CONFLICT')
}
export async function inspectWork(
  tx: Tx,
  ctx: Context,
  project: string,
  rows: WorkRow[],
): Promise<WorkAnalysis> {
  const info = await getProject(tx, ctx, project)
  const { boards, teams } = await planOptions(tx, ctx)
  const usable = new Set(boards.filter((b) => b.project_id === info.id || !!b.filter_id).map((b) => b.id))
  return {
    count: rows.length,
    teams: [...new Set(rows.map((r) => r.team))].sort(),
    statuses: [...new Set(rows.map((r) => r.status))].sort(),
    target_types: info.types.filter((t) => ordinaryType(t) && (t.level === 0 || t.level === 1)),
    target_teams: teams
      .filter((t) => t.board_id && usable.has(t.board_id))
      .map(({ id, name }) => ({ id, name })),
    target_statuses: info.statuses.filter(ordinaryStatus),
    priorities: info.priorities,
    resolutions: info.resolutions,
  }
}
