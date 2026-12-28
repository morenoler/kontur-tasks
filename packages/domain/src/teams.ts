import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/goals-schema.js'
import type { TeamInput, Team } from '../../contracts/src/goals.js'
import { invalidateAccess, lockAccess } from './access.js'
import { audit } from './audit.js'
import { boardFilterVisible, requireBoard } from './board-source.js'
import { manager, type Context } from './context.js'
import { checkVersion, Problem, invalid } from './errors.js'
import { emitEvent } from './events.js'
import { paging } from './members.js'
import { projectVisible } from './permissions.js'

export type TeamQuery = { limit?: number; cursor?: string }
export function internalMember(ctx: Context) {
  if (ctx.role === 'guest' || ctx.role === 'customer') throw new Problem('FORBIDDEN')
}

export async function activeMembers(tx: Tx, ids: string[]) {
  const found = await tx
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .where('m.state', '=', 'ACTIVE')
    .where('u.state', '=', 'ACTIVE')
    .where('m.role', 'in', ['owner', 'admin', 'member'])
    .where(sql<boolean>`NOT (u.rule_service OR u.form_service)`)
    .where('m.user_id', 'in', ids)
    .select('m.user_id')
    .execute()
  if (found.length !== ids.length) invalid('member_ids', 'USER_UNAVAILABLE')
}

export async function announceChange(
  tx: Tx,
  ctx: Context,
  type: 'team' | 'goal',
  item: { id: string; version: string },
  event: string,
) {
  const action = type + '.' + event
  await audit(tx, ctx, {
    target_type: type,
    target_id: item.id,
    action,
    changes: { version: Number(item.version) },
  })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: type,
    aggregate_id: item.id,
    aggregate_version: item.version,
    event_type: action,
    correlation_id: ctx.trace_id,
  })
}

function teams(tx: Tx, ctx: Context) {
  internalMember(ctx)
  return tx.selectFrom('teams as team').select([
    'team.id',
    'team.owner_id',
    'team.name',
    'team.description',
    sql<number>`team.version::float8`.as('version'),
    sql<
      string | null
    >`(select b.id from public.boards b join public.projects p on p.tenant_id=b.tenant_id and p.id=b.home_project_id
    where b.id=team.board_id and ${projectVisible(ctx, 'p', true)} and ${boardFilterVisible(ctx)})`.as(
      'board_id',
    ),
    sql<boolean>`(team.owner_id=${ctx.user_id}::uuid or ${manager(ctx)}::boolean)`.as('can_edit'),
    sql<string[]>`array(select tm.user_id from public.team_members tm
      join public.memberships m on m.tenant_id=tm.tenant_id and m.user_id=tm.user_id
      join public.users u on u.id=m.user_id where tm.team_id=team.id and m.state='ACTIVE' and u.state='ACTIVE'
      and m.role in ('owner','admin','member') order by tm.user_id)`.as('member_ids'),
  ])
}

export async function getTeam(tx: Tx, ctx: Context, id: string): Promise<Team> {
  const row = await teams(tx, ctx).where('team.id', '=', id).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return row
}

export async function listTeams(tx: Tx, ctx: Context, secret: string, query: TeamQuery) {
  const page = paging(ctx, secret, 'teams', query),
    after = page.position<string>()
  const rows = await teams(tx, ctx)
    .$if(!!after, (q) => q.where('team.id', '>', after!))
    .orderBy('team.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows, (r) => r.id)
}

export async function manageTeam(tx: Tx, ctx: Context, id: string, lock = false) {
  internalMember(ctx)
  const q = tx.selectFrom('teams').selectAll().where('id', '=', id)
  const row = await (lock ? q.forUpdate() : q).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (!manager(ctx) && ctx.user_id !== row.owner_id) throw new Problem('FORBIDDEN')
  return row
}

export async function saveTeam(
  tx: Tx,
  ctx: Context,
  input: Partial<TeamInput>,
  id?: string,
  version?: number,
) {
  internalMember(ctx)
  const changesAccess = !!id && (input.member_ids !== undefined || input.owner_id !== undefined)
  if (changesAccess) await lockAccess(tx, ctx)
  const existing = id ? await manageTeam(tx, ctx, id, true) : null
  if (existing) checkVersion(existing.version, version)
  const owner_id = input.owner_id ?? existing?.owner_id ?? ctx.user_id
  if (!existing && owner_id !== ctx.user_id && !manager(ctx)) throw new Problem('FORBIDDEN')
  if (input.board_id) {
    const board = await requireBoard(tx, ctx, input.board_id)
    if (board.archived_at) throw new Problem('CONFLICT')
  }
  const members = input.member_ids?.map((id) => id.toLowerCase())
  const combined = new Set(members ?? [])
  combined.add(owner_id.toLowerCase())
  if (existing && !members && existing.owner_id !== owner_id) {
    const count = await tx
      .selectFrom('team_members')
      .where('team_id', '=', existing.id)
      .where('user_id', '!=', owner_id)
      .select(sql<number>`count(*)::int`.as('count'))
      .executeTakeFirstOrThrow()
    if (count.count >= 500) invalid('member_ids', 'LIMIT_EXCEEDED')
  }
  if (combined.size > 500) invalid('member_ids', 'LIMIT_EXCEEDED')
  await activeMembers(tx, [...combined])
  const tenant_id = ctx.tenant_id
  const fields = {
    name: input.name ?? existing!.name,
    description: input.description ?? existing?.description ?? '',
    owner_id,
    board_id: input.board_id === undefined ? (existing?.board_id ?? null) : input.board_id,
  }
  const row = existing
    ? await tx
        .updateTable('teams')
        .set({ ...fields, version: version! + 1, updated_at: new Date() })
        .where('id', '=', existing.id)
        .returningAll()
        .executeTakeFirstOrThrow()
    : await tx
        .insertInto('teams')
        .values({ ...fields, tenant_id })
        .returningAll()
        .executeTakeFirstOrThrow()
  if (existing && members)
    await tx
      .deleteFrom('team_members')
      .where('team_id', '=', row.id)
      .where('user_id', 'not in', [...combined])
      .execute()
  await tx
    .insertInto('team_members')
    .values([...combined].map((user_id) => ({ tenant_id, team_id: row.id, user_id })))
    .onConflict((c) => c.columns(['tenant_id', 'team_id', 'user_id']).doNothing())
    .execute()
  if (changesAccess) await invalidateAccess(tx, ctx)
  await announceChange(tx, ctx, 'team', row, existing ? 'updated' : 'created')
  return getTeam(tx, ctx, row.id)
}
