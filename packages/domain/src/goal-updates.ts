import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { UpdateRow } from '../../db/src/goals-schema.js'
import type { GoalUpdateInput, GoalUpdate, GoalNotice } from '../../contracts/src/goals.js'
import type { Context } from './context.js'
import { checkVersion, Problem, invalid } from './errors.js'
import { paging } from './members.js'
import { goalAccess, goalLinks, goalManager, goalVisible } from './goals.js'
import { announceChange, type TeamQuery } from './teams.js'

export type FeedQuery = TeamQuery & { unread_only?: 'true' | 'false' }

export async function setGoalSubscription(tx: Tx, ctx: Context, id: string, subscribed: boolean) {
  await goalAccess(tx, ctx, id, false, true)
  if (subscribed)
    await tx
      .insertInto('goal_subscriptions')
      .values({ tenant_id: ctx.tenant_id, goal_id: id, user_id: ctx.user_id })
      .onConflict((c) => c.columns(['tenant_id', 'goal_id', 'user_id']).doNothing())
      .execute()
  else
    await tx
      .deleteFrom('goal_subscriptions')
      .where('goal_id', '=', id)
      .where('user_id', '=', ctx.user_id)
      .execute()
  return { subscribed }
}

async function resolveUpdates(tx: Tx, ctx: Context, rows: UpdateRow[]): Promise<GoalUpdate[]> {
  const links = await goalLinks(tx, ctx, [...new Set(rows.map((r) => r.goal_id))])
  return rows.map(
    ({ id, goal_id, goal_version, author_id, created_at, state, body, current_value, link_ids }) => ({
      id,
      goal_id,
      goal_version: Number(goal_version),
      author_id,
      created_at: created_at.toISOString(),
      state,
      body,
      current: current_value,
      links: links.filter((l) => l.goal_id === goal_id && link_ids.includes(l.link.id)).map((l) => l.link),
    }),
  )
}

export async function postUpdate(
  tx: Tx,
  ctx: Context,
  goalId: string,
  input: GoalUpdateInput,
  version?: number,
) {
  const goal = await goalAccess(tx, ctx, goalId, true, true)
  checkVersion(goal.version, version)
  const current_value = input.current === undefined ? goal.current_value : input.current
  if ((goal.unit === null) !== (current_value === null)) invalid('current', 'INCOMPLETE_SCALE')
  const changed = await tx
    .updateTable('goals')
    .set({ updated_at: new Date(), version: version! + 1, current_value, state: input.state ?? goal.state })
    .where('id', '=', goalId)
    .returningAll()
    .executeTakeFirstOrThrow()
  const sources = await goalLinks(tx, ctx, [goalId])
  const update = await tx
    .insertInto('goal_updates')
    .values({
      tenant_id: ctx.tenant_id,
      goal_id: goalId,
      goal_version: changed.version,
      author_id: ctx.user_id,
      state: changed.state,
      current_value,
      body: input.body,
      link_ids: sources.map((s) => s.link.id),
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  // Персональная запись содержит только идентификатор обновления. Проверка
  // актуального доступа к цели и к каждой ссылке выполняется при чтении ленты.
  await sql`insert into public.goal_notices(tenant_id,update_id,user_id)
    select s.tenant_id,${update.id}::uuid,s.user_id from public.goal_subscriptions s
      join public.memberships m on m.tenant_id=s.tenant_id and m.user_id=s.user_id
      join public.users u on u.id=m.user_id
    where s.goal_id=${goalId}::uuid and s.tenant_id=${ctx.tenant_id}::uuid and m.state='ACTIVE'
      and m.role in ('owner','admin','member') and u.state='ACTIVE'
    on conflict(tenant_id,update_id,user_id) do nothing`.execute(tx)
  await announceChange(tx, ctx, 'goal', changed, 'posted')
  return (await resolveUpdates(tx, ctx, [update]))[0]!
}

export async function getUpdate(tx: Tx, ctx: Context, goalId: string, id: string) {
  await goalAccess(tx, ctx, goalId)
  const row = await tx
    .selectFrom('goal_updates')
    .where('goal_id', '=', goalId)
    .where('id', '=', id)
    .selectAll()
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return (await resolveUpdates(tx, ctx, [row]))[0]!
}

export async function listUpdates(tx: Tx, ctx: Context, goalId: string, secret: string, query: TeamQuery) {
  await goalAccess(tx, ctx, goalId)
  const page = paging(ctx, secret, 'goal-updates/' + goalId, query),
    after = page.position<number>()
  const rows = await tx
    .selectFrom('goal_updates')
    .where('goal_id', '=', goalId)
    .selectAll()
    .$if(!!after, (q) => q.where('goal_version', '<', String(after)))
    .orderBy('goal_version', 'desc')
    .limit(page.size + 1)
    .execute()
  return page.finish(await resolveUpdates(tx, ctx, rows), (r) => r.goal_version)
}

function feed(tx: Tx, ctx: Context, manage: boolean) {
  return tx
    .selectFrom('goal_notices as n')
    .innerJoin('goal_updates as u', 'u.id', 'n.update_id')
    .innerJoin('goals as g', 'g.id', 'u.goal_id')
    .where('n.user_id', '=', ctx.user_id)
    .where(goalVisible(ctx, manage))
    .selectAll('u')
    .select([
      'n.id as notice_id',
      'n.version as notice_version',
      'n.read',
      sql<string>`to_char(n.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('position'),
    ])
}

export async function listGoalNotices(tx: Tx, ctx: Context, secret: string, query: FeedQuery) {
  const page = paging(ctx, secret, 'goal-inbox', query)
  const after = page.position<{ created: string; id: string }>()
  let q = feed(tx, ctx, await goalManager(tx, ctx))
  if (query.unread_only === 'true') q = q.where('n.read', '=', false)
  if (after) q = q.where(sql<boolean>`(n.created_at,n.id)<(${after.created}::timestamptz,${after.id}::uuid)`)
  const rows = await q
    .orderBy('n.created_at', 'desc')
    .orderBy('n.id', 'desc')
    .limit(page.size + 1)
    .execute()
  const slice = page.finish(rows, (r) => ({ created: r.position, id: r.notice_id }))
  const updates = await resolveUpdates(tx, ctx, slice.data)
  const data: GoalNotice[] = slice.data.map((r, i) => ({
    id: r.notice_id,
    version: Number(r.notice_version),
    read: r.read,
    update: updates[i]!,
  }))
  return { ...slice, data }
}

export async function noticeAccess(tx: Tx, ctx: Context, id: string, lock = false) {
  const q = feed(tx, ctx, await goalManager(tx, ctx)).where('n.id', '=', id)
  const row = await (lock ? q.forUpdate('n') : q).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return row
}

export async function markGoalNotice(
  tx: Tx,
  ctx: Context,
  id: string,
  read: boolean,
  version?: number,
): Promise<GoalNotice> {
  const row = await noticeAccess(tx, ctx, id, true)
  checkVersion(row.notice_version, version)
  const changed = await tx
    .updateTable('goal_notices')
    .where('id', '=', id)
    .set({ updated_at: new Date(), version: version! + 1, read })
    .returning('version')
    .executeTakeFirstOrThrow()
  return { id, version: Number(changed.version), read, update: (await resolveUpdates(tx, ctx, [row]))[0]! }
}
