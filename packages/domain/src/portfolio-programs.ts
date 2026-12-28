import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/portfolio-schema.js'
import type {
  Program,
  ProgramInput,
  ProgramEdit,
  ProgramsQuery,
} from '../../contracts/src/portfolio-model.js'
import { activeContext, type Context } from './context.js'
import { requireFeature } from './features.js'
import { activeMembers, internalMember } from './teams.js'
import { goalAccess, goalManager, goalVisible } from './goals.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { paging } from './members.js'
import { lockAccess, accessEvent } from './access.js'

export async function requirePortfolio(tx: Tx, ctx: Context) {
  internalMember(ctx)
  for (const feature of ['PORTFOLIO', 'PLANS', 'GOALS'] as const) await requireFeature(tx, ctx, feature)
}

export async function portfolioEvent(
  tx: Tx,
  ctx: Context,
  kind: 'portfolio_program' | 'program_increment' | 'team_commitment',
  row: { id: string; version: string },
  event: string,
) {
  const action = kind + '.' + event
  await audit(tx, ctx, {
    action,
    target_id: row.id,
    target_type: kind,
    changes: { version: Number(row.version) },
  })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: kind,
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: ctx.trace_id,
  })
}

function programs(tx: Tx, ctx: Context, all: boolean) {
  return tx
    .selectFrom('portfolio_programs as p')
    .innerJoin('goals as g', 'g.id', 'p.goal_id')
    .innerJoin('users as u', 'u.id', 'p.manager_id')
    .where(goalVisible(ctx, all))
    .select([
      'p.id',
      'p.version',
      'p.name',
      'p.goal_id',
      'g.name as goal_name',
      'p.manager_id',
      'u.name as manager_name',
      sql<boolean>`(${all}::boolean or g.owner_id=${ctx.user_id}::uuid)`.as('can_edit'),
      sql<boolean>`p.manager_id=${ctx.user_id}::uuid`.as('can_manage'),
    ])
}
type Row = Awaited<ReturnType<ReturnType<typeof programs>['executeTakeFirstOrThrow']>>
function card(row: Row): Program {
  return {
    id: row.id,
    version: Number(row.version),
    name: row.name,
    goal: { id: row.goal_id, name: row.goal_name },
    manager: { id: row.manager_id, name: row.manager_name },
    can_edit: row.can_edit,
    can_manage: row.can_manage,
  }
}
export async function listPrograms(tx: Tx, ctx: Context, secret: string, params: ProgramsQuery) {
  await requirePortfolio(tx, ctx)
  const page = paging(ctx, secret, 'portfolio.programs', params)
  const after = page.position<string>()
  let query = programs(tx, ctx, await goalManager(tx, ctx))
  if (params.goal_id) query = query.where('p.goal_id', '=', params.goal_id)
  if (after) query = query.where('p.id', '>', after)
  const rows = await query
    .orderBy('p.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(card), (r) => r.id)
}

export async function getProgram(
  tx: Tx,
  ctx: Context,
  id: string,
  action: 'read' | 'manage' | 'edit' = 'read',
  lock = false,
) {
  await requirePortfolio(tx, ctx)
  let query = programs(tx, ctx, await goalManager(tx, ctx)).where('p.id', '=', id)
  if (lock) query = query.forUpdate('p')
  const row = await query.executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (action !== 'read' && !row[`can_${action}`]) throw new Problem('FORBIDDEN')
  return card(row)
}

export async function authorizeProgram(tx: Tx, ctx: Context, input: ProgramInput) {
  await requirePortfolio(tx, ctx)
  await goalAccess(tx, ctx, input.goal_id, true)
}

async function validateManager(tx: Tx, ctx: Context, manager: string, goal: string) {
  await activeMembers(tx, [manager])
  if (manager.toLowerCase() === ctx.user_id) return
  const principal = await activeContext(tx, { ...ctx, user_id: manager.toLowerCase() })
  const visible = await tx
    .selectFrom('goals as g')
    .where('g.id', '=', goal)
    .where(goalVisible(principal, await goalManager(tx, principal)))
    .select('g.id')
    .executeTakeFirst()
  if (!visible) invalid('manager_id', 'USER_UNAVAILABLE')
}

export async function createProgram(tx: Tx, ctx: Context, input: ProgramInput) {
  await authorizeProgram(tx, ctx, input)
  await validateManager(tx, ctx, input.manager_id, input.goal_id)
  const row = await tx
    .insertInto('portfolio_programs')
    .values({ tenant_id: ctx.tenant_id, ...input })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  await portfolioEvent(tx, ctx, 'portfolio_program', row, 'created')
  return { id: row.id, version: Number(row.version) }
}
export async function editProgram(tx: Tx, ctx: Context, id: string, input: ProgramEdit, version?: number) {
  await lockAccess(tx, ctx)
  const prior = await getProgram(tx, ctx, id, 'edit', true)
  checkVersion(prior.version, version)
  await validateManager(tx, ctx, input.manager_id, prior.goal.id)
  const row = await tx
    .updateTable('portfolio_programs')
    .where('id', '=', id)
    .set({ ...input, version: sql`version+1`, updated_at: new Date() })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  if (input.manager_id.toLowerCase() !== prior.manager.id)
    await accessEvent(tx, ctx, 'portfolio_program', row, { version: Number(row.version) })
  else await portfolioEvent(tx, ctx, 'portfolio_program', row, 'updated')
  return { id: row.id, version: Number(row.version) }
}
