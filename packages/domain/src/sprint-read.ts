import { sql, type Selectable } from 'kysely'
import type { DB, Tx } from '../../db/src/index.js'
import type { SprintQuery, SprintRef, SprintSummary, SprintVolume } from '../../contracts/src/sprints.js'
import { requireBoard } from './board-source.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { issueRows } from './issue-read.js'
import { paging } from './members.js'
import { issueVisible } from './permissions.js'

export type Iteration = Selectable<DB['sprints']>
export type SprintBoard = Awaited<ReturnType<typeof requireBoard>>

export async function readSprint(tx: Tx, ctx: Context, id: string, manage = false) {
  const sprint = await tx.selectFrom('sprints').selectAll().where('id', '=', id).executeTakeFirst()
  if (!sprint) throw new Problem('NOT_FOUND')
  const board = await requireBoard(tx, ctx, sprint.board_id, manage ? 'sprint.manage' : 'project.view')
  return { sprint, board }
}

export function sprintRef(s: Iteration, board: SprintBoard): SprintRef {
  return {
    id: s.id,
    version: Number(s.version),
    board_id: s.board_id,
    state: s.state,
    name: s.name,
    goal: s.goal,
    starts_at: s.starts_at?.toISOString() ?? null,
    ends_at: s.ends_at?.toISOString() ?? null,
    started_at: s.started_at?.toISOString() ?? null,
    closed_at: s.closed_at?.toISOString() ?? null,
    estimate_unit: s.estimate_unit ?? board.estimate_unit,
  }
}

const zero: SprintVolume = {
  count: 0,
  estimate: 0,
  unestimated: 0,
  done: 0,
  done_estimate: 0,
  remaining_seconds: 0,
  flagged: 0,
}
const done = sql<boolean>`(m.measure->>'category'='DONE' and m.measure->>'resolution_id' is not null)`
async function volumes(tx: Tx, ctx: Context, ids: string[]) {
  if (!ids.length) return new Map<string, SprintVolume>()
  const rows = await tx
    .selectFrom('sprint_items as m')
    .innerJoin('issues as i', 'i.id', 'm.issue_id')
    .where('m.sprint_id', 'in', ids)
    .where(issueVisible(ctx, 'i', false))
    .groupBy('m.sprint_id')
    .select([
      'm.sprint_id',
      sql<number>`count(*)::int`.as('count'),
      sql<number>`coalesce(sum((m.measure->>'estimate')::numeric),0)::float8`.as('estimate'),
      sql<number>`(count(*) filter (where m.measure->>'estimate' is null))::int`.as('unestimated'),
      sql<number>`(count(*) filter (where ${done}))::int`.as('done'),
      sql<number>`coalesce(sum((m.measure->>'estimate')::numeric) filter(where ${done}),0)::float8`.as(
        'done_estimate',
      ),
      sql<number>`coalesce(sum((m.measure->>'remaining_seconds')::bigint),0)::float8`.as('remaining_seconds'),
      sql<number>`(count(*) filter (where (m.measure->>'flagged')::boolean))::int`.as('flagged'),
    ])
    .execute()
  return new Map(rows.map(({ sprint_id, ...volume }) => [sprint_id, volume]))
}

export async function sprintSummary(
  tx: Tx,
  ctx: Context,
  sprint: Iteration,
  board: SprintBoard,
): Promise<SprintSummary> {
  const totals = await volumes(tx, ctx, [sprint.id])
  return { ...sprintRef(sprint, board), volume: totals.get(sprint.id) ?? zero }
}

export async function sprintList(tx: Tx, ctx: Context, secret: string, boardId: string, params: SprintQuery) {
  const board = await requireBoard(tx, ctx, boardId)
  const page = paging(ctx, secret, 'sprints/' + boardId, params)
  const last = page.position<{ id: string }>()
  let query = tx.selectFrom('sprints').selectAll().where('board_id', '=', boardId)
  if (params.state) query = query.where('state', '=', params.state)
  if (last) query = query.where('id', '>', last.id)
  const rows = await query
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  const totals = await volumes(
    tx,
    ctx,
    rows.map((s) => s.id),
  )
  return page.finish(
    rows.map((s) => ({ ...sprintRef(s, board), volume: totals.get(s.id) ?? zero })),
    (s) => ({ id: s.id }),
  )
}

export async function sprintDetail(tx: Tx, ctx: Context, secret: string, id: string, params: SprintQuery) {
  const { sprint, board } = await readSprint(tx, ctx, id)
  const page = paging(ctx, secret, 'sprint/' + id + '/' + sprint.version, params)
  const last = page.position<{ id: string }>()
  let query = issueRows(tx, ctx, false)
    .innerJoin('sprint_items as m', 'm.issue_id', 'i.id')
    .where('m.sprint_id', '=', id)
    .select([
      sql<number | null>`(m.measure->>'estimate')::float8`.as('estimate'),
      done.as('done'),
      sql<number | null>`i.original_seconds::float8`.as('original_seconds'),
      sql<number | null>`(m.measure->>'remaining_seconds')::float8`.as('remaining_seconds'),
    ])
  if (last) query = query.where('i.id', '>', last.id)
  const rows = await query
    .orderBy('i.id')
    .limit(page.size + 1)
    .execute()
  return { ...(await sprintSummary(tx, ctx, sprint, board)), ...page.finish(rows, (row) => ({ id: row.id })) }
}
