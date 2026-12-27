import { sql, type RawBuilder } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { RankInput } from '../../contracts/src/boards.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { issueVisible, requireIssue, requireProject } from './permissions.js'
import { lockProject } from './issues.js'

export async function authorizeRank(tx: Tx, ctx: Context, id: string, input: RankInput) {
  const board = await tx
    .selectFrom('boards')
    .select(['project_id', 'filter_id'])
    .where('id', '=', id)
    .executeTakeFirst()
  if (!board || board.filter_id) throw new Problem('NOT_FOUND')
  await requireProject(tx, ctx, board.project_id, 'board.rank')
  await requireIssue(tx, ctx, input.issue_id, 'board.rank')
  if (input.before_issue_id) await requireIssue(tx, ctx, input.before_issue_id)
  return board
}

// Use every reservation, including items hidden by access levels, filters or
// archival. No row belonging to another board is affected.
async function compact(tx: Tx, id: string) {
  await sql`with positions as (
   select id, row_number() over(order by rank_value,issue_id)*1024 as n
   from public.board_ranks where board_id=${id}::uuid
 ) update public.board_ranks r set rank_value=p.n,version=r.version+1,updated_at=clock_timestamp()
 from positions p where r.id=p.id and r.rank_value<>p.n`.execute(tx)
}

async function allocate(tx: Tx, ctx: Context, id: string, selection: RawBuilder<boolean>) {
  const top = await tx
    .selectFrom('board_ranks')
    .select('rank_value')
    .where('board_id', '=', id)
    .orderBy('rank_value', 'desc')
    .limit(1)
    .executeTakeFirst()
  if (top && BigInt(top.rank_value) > 2n ** 62n) await compact(tx, id)
  await sql`insert into public.board_ranks(tenant_id,board_id,issue_id,rank_value)
    select i.tenant_id,${id}::uuid,i.id,
    (select coalesce(max(rank_value),0) from public.board_ranks where board_id=${id}::uuid)
    + 1024*row_number() over(order by i.key collate "C",i.id)
    from public.issues i where ${issueVisible(ctx)} and (${selection})
    and not exists(select from public.board_ranks r
      where r.tenant_id=i.tenant_id and r.board_id=${id}::uuid and r.issue_id=i.id)`.execute(tx)
}
async function between(tx: Tx, id: string, input: RankInput) {
  const right = input.before_issue_id
    ? await tx
        .selectFrom('board_ranks')
        .select('rank_value')
        .where('board_id', '=', id)
        .where('issue_id', '=', input.before_issue_id)
        .where('in_backlog', '=', input.in_backlog)
        .executeTakeFirst()
    : undefined
  if (input.before_issue_id && !right) throw new Problem('CONFLICT')
  let previous = tx
    .selectFrom('board_ranks')
    .select('rank_value')
    .where('board_id', '=', id)
    .where('issue_id', '!=', input.issue_id)
  if (right) previous = previous.where('rank_value', '<', right.rank_value)
  const left = await previous.orderBy('rank_value', 'desc').limit(1).executeTakeFirst()
  const lower = BigInt(left?.rank_value ?? 0)
  if (!right) return lower + 1024n
  const upper = BigInt(right.rank_value)
  return upper - lower < 2n ? null : (upper + lower) / 2n
}

export async function rankIssue(tx: Tx, ctx: Context, id: string, input: RankInput, expected?: number) {
  const initial = await authorizeRank(tx, ctx, id, input)
  await lockProject(tx, ctx, initial.project_id)
  const board = await tx
    .selectFrom('boards')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  checkVersion(board.version, expected)
  await authorizeRank(tx, ctx, id, input)
  const { issue_id, in_backlog } = input
  const before_issue_id = input.before_issue_id ?? null
  if (issue_id === before_issue_id) invalid('before_issue_id', 'SELF')
  if (in_backlog && (board.kind !== 'KANBAN' || !board.layout.backlog)) invalid('in_backlog', 'UNAVAILABLE')
  const selection = sql<boolean>`i.project_id=${board.project_id}::uuid and exists(
  select from public.board_column_statuses m where m.tenant_id=i.tenant_id
   and m.board_id=${id}::uuid and m.status_id=i.status_id)`
  const ids = before_issue_id ? [issue_id, before_issue_id] : [issue_id]
  const candidates = await tx
    .selectFrom('issues as i')
    .select('i.id')
    .where('i.id', 'in', ids)
    .where(issueVisible(ctx))
    .where(selection)
    .orderBy('i.id')
    .forShare('i')
    .execute()
  if (candidates.length !== ids.length) throw new Problem('CONFLICT')
  await allocate(tx, ctx, id, selection)
  let next = await between(tx, id, input)
  if (next === null) {
    await compact(tx, id)
    next = await between(tx, id, input)
    if (next === null) throw new Problem('CONFLICT')
  }
  await tx
    .updateTable('board_ranks')
    .set({ rank_value: next, in_backlog, version: sql<string>`version+1`, updated_at: new Date() })
    .where('board_id', '=', id)
    .where('issue_id', '=', issue_id)
    .returning('id')
    .executeTakeFirstOrThrow()
  const version = Number(board.version) + 1
  await tx.updateTable('boards').set({ version, updated_at: new Date() }).where('id', '=', id).execute()
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'board',
    aggregate_id: id,
    aggregate_version: version,
    event_type: 'board.ranked',
    correlation_id: ctx.trace_id,
  })
  return { board_id: id, version, issue_id, before_issue_id, in_backlog }
}
