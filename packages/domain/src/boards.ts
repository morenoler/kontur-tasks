import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import type { Status } from '../../contracts/src/types.js'
import { projectVisible, issueVisible } from './permissions.js'
import { issueRows } from './issue-read.js'
import { paging } from './members.js'
import { invalid, Problem } from './errors.js'

export async function getBoard(
  tx: Tx,
  ctx: Context,
  secret: string,
  id: string,
  params: { column_id?: string; limit?: number; cursor?: string } = {},
) {
  const board = await tx
    .selectFrom('boards as b')
    .innerJoin('projects as p', 'p.id', 'b.project_id')
    .select(['b.id', 'b.name', 'b.project_id', 'b.version', 'p.archived_at'])
    .select(
      sql<boolean>`exists(select 1 from public.favorites f where f.tenant_id=b.tenant_id
      and f.board_id=b.id and f.user_id=${ctx.user_id}::uuid)`.as('favorite'),
    )
    .where('b.id', '=', id)
    .where(projectVisible(ctx, 'p'))
    .executeTakeFirst()
  if (!board) throw new Problem('NOT_FOUND')
  const scope = board.archived_at ? 'archived-project' : true
  if (params.cursor && !params.column_id) invalid('column_id', 'REQUIRED_WITH_CURSOR')
  let columns = tx
    .selectFrom('board_columns as c')
    .select(['c.id', 'c.name', 'c.name_en'])
    .select(
      sql<
        Status[]
      >`coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'code',s.code,'name',s.name,'name_en',s.name_en,'category',s.category) order by s.position)
    from public.board_column_statuses m join public.statuses s on s.id=m.status_id and s.tenant_id=m.tenant_id
    where m.tenant_id=c.tenant_id and m.column_id=c.id),'[]'::jsonb)`.as('statuses'),
    )
    .where('c.board_id', '=', board.id)
  if (params.column_id) columns = columns.where('c.id', '=', params.column_id)
  const config = await columns.orderBy('c.position').execute()
  if (!config.length) throw new Problem('NOT_FOUND')
  const page = (column_id: string) =>
    paging(ctx, secret, 'board/' + id + '/' + board.version, { ...params, column_id })
  const first = page(config[0]!.id)
  const last = first.position<{ updated_at: string; id: string }>()
  // Count only visible records. Build each column from an indexed lateral slice so page size bounds hydration.
  const counts = await tx
    .selectFrom('issues as i')
    .innerJoin('board_column_statuses as m', 'm.status_id', 'i.status_id')
    .where('m.board_id', '=', id)
    .where('i.project_id', '=', board.project_id)
    .where(issueVisible(ctx, 'i', scope))
    .groupBy('m.column_id')
    .select(['m.column_id', sql<number>`count(*)::int`.as('total')])
    .execute()
  let cards = issueRows(tx, ctx, scope)
    .innerJoin('board_column_statuses as m', 'm.status_id', 'i.status_id')
    .where('m.board_id', '=', id)
    .where('i.project_id', '=', board.project_id)
    .where(sql<boolean>`m.column_id=col.id`)
  if (last)
    cards = cards.where(sql<boolean>`(i.updated_at,i.id)<(${last.updated_at}::timestamptz,${last.id}::uuid)`)
  const slice = cards
    .orderBy('i.updated_at', 'desc')
    .orderBy('i.id', 'desc')
    .limit(first.size + 1)
    .as('card')
  const cardsByColumn = await tx
    .selectFrom('board_columns as col')
    .innerJoinLateral(slice, (j) => j.onTrue())
    .select('col.id as column_id')
    .selectAll('card')
    .where('col.board_id', '=', id)
    .where(
      'col.id',
      'in',
      config.map((c) => c.id),
    )
    .orderBy('col.position')
    .orderBy('card.updated_at', 'desc')
    .orderBy('card.id', 'desc')
    .execute()
  return {
    id: board.id,
    favorite: board.favorite,
    name: board.name,
    version: Number(board.version),
    columns: config.map((col) => {
      const rows = cardsByColumn.flatMap(({ column_id, ...card }) => (column_id === col.id ? [card] : []))
      const parts = page(col.id).finish(rows, ({ updated_at, id }) => ({ updated_at, id }))
      return { ...col, ...parts, count: counts.find((c) => c.column_id === col.id)?.total ?? 0 }
    }),
  }
}
