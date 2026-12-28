import { sql, type RawBuilder } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import type { Status } from '../../contracts/src/types.js'
import { defaultLayout, type BoardQuery, type BoardLayout } from '../../contracts/src/boards.js'
import { id as uuid } from '../../contracts/src/base.js'
import { issueVisible, catalogVisible } from './permissions.js'
import { boardRef, boardSource, requireBoard, sourceStatuses, matchQuery } from './board-source.js'
import { issueRows } from './issue-read.js'
import { paging } from './members.js'
import { invalid, Problem } from './errors.js'

type Lane = { id: string; name: string } | null
async function grouping(
  tx: Tx,
  ctx: Context,
  layout: BoardLayout,
  mode: NonNullable<BoardQuery['group_by']>,
  instant: string,
): Promise<RawBuilder<Lane>> {
  if (mode === 'ASSIGNEE')
    return sql<Lane>`case when assignee.id is not null then jsonb_build_object('id',assignee.id,'name',assignee.name) end`
  if (mode === 'EPIC')
    return sql<Lane>`(
   select jsonb_build_object('id',epic.id,'name',epic.key||' · '||epic.summary)
   from public.issues epic join public.issue_types et on et.id=epic.type_id and et.tenant_id=epic.tenant_id
   where et.level=1 and epic.id=case when it.level=-1 then parent.parent_id else parent.id end and ${issueVisible(ctx, 'epic')}
 )`
  // One card occupies one lane even if several fixes ship independently.
  if (mode === 'VERSION')
    return sql<Lane>`(
      select jsonb_build_object('id',string_agg(r.id::text,',' order by r.id),
        'name',string_agg(r.name,' · ' order by r.name,r.id))
      from public.issue_releases ir join public.releases r
        on (r.tenant_id,r.project_id,r.id)=(ir.tenant_id,ir.project_id,ir.release_id)
      where ir.issue_id=i.id and ir.tenant_id=i.tenant_id and ir.kind='FIX' and r.deleted_at is null
      having count(*)>0
    )`
  if (mode === 'QUERY') {
    if (!layout.lanes.length) invalid('group_by', 'UNAVAILABLE')
    const tests = []
    for (const [n, rule] of layout.lanes.entries()) {
      const match = await matchQuery(tx, ctx, rule.query, instant)
      tests.push(
        sql`when ${match} then jsonb_build_object('id',${String(n)}::text,'name',${rule.name}::text)`,
      )
    }
    return sql<Lane>`case ${sql.join(tests, sql` `)} else null end`
  }
  return sql<Lane>`null::jsonb`
}
export async function getBoard(tx: Tx, ctx: Context, secret: string, id: string, params: BoardQuery = {}) {
  const board = await requireBoard(tx, ctx, id)
  const scope = board.archived_at ? 'archived-project' : true
  if (params.cursor && !params.column_id) invalid('column_id', 'REQUIRED_WITH_CURSOR')
  const instant = new Date().toISOString()
  const source = await boardSource(tx, ctx, board, instant)
  const layout = { ...defaultLayout, ...board.layout } as BoardLayout
  const filters = await tx
    .selectFrom('board_quick_filters')
    .select(['id', 'name', 'query'])
    .where('board_id', '=', id)
    .orderBy('position')
    .execute()
  const active = Array.isArray(params.quick_filter_ids)
    ? params.quick_filter_ids
    : (params.quick_filter_ids?.split(',') ?? [])
  if (new Set(active).size !== active.length || active.length > 24) invalid('quick_filter_ids')
  const matches: RawBuilder<boolean>[] = []
  for (const filterId of active) {
    const filter = filters.find((f) => f.id === filterId)
    if (!filter || !uuid.safeParse(filterId).success) invalid('quick_filter_ids', 'UNAVAILABLE')
    matches.push(await matchQuery(tx, ctx, filter.query, instant))
  }
  if (params.q)
    matches.push(
      sql<boolean>`strpos(lower((i.key||' '||i.summary) collate pg_catalog."pg_c_utf8"),lower(${params.q}::text collate pg_catalog."pg_c_utf8"))>0`,
    )
  const selected = matches.length ? sql<boolean>`(${sql.join(matches, sql` and `)})` : sql<boolean>`true`
  const lane = await grouping(tx, ctx, layout, params.group_by ?? layout.swimlanes, instant)
  const backlog = params.view === 'BACKLOG'
  if (params.group_by === 'VERSION' && !backlog) invalid('group_by', 'BACKLOG_REQUIRED')
  const scrum = board.kind === 'SCRUM'
  if (backlog && !scrum && (board.kind !== 'KANBAN' || !layout.backlog)) invalid('view', 'UNAVAILABLE')
  if (params.sprint_id && (!scrum || backlog)) invalid('sprint_id', 'UNAVAILABLE')
  const owner = sql`case when it.level=-1 then i.parent_id else i.id end`
  const assigned = sql<boolean>`exists(select from public.sprint_memberships sm where sm.tenant_id=i.tenant_id and sm.issue_id=${owner} and sm.left_at is null)`
  const work = scrum
    ? sql<boolean>`(it.level in (0,-1) and exists(select from public.sprint_memberships sm
      join public.sprints sp on sp.tenant_id=sm.tenant_id and sp.id=sm.sprint_id
      where sm.tenant_id=i.tenant_id and sm.issue_id=${owner} and sm.left_at is null and sp.state='ACTIVE' and sp.board_id=${id}::uuid))`
    : sql<boolean>`not coalesce(r.in_backlog,false)`
  let view = backlog ? sql<boolean>`r.in_backlog` : work
  if (scrum && backlog)
    view = sql<boolean>`(it.level in (0,-1) and not ${assigned} and exists(
    select from public.statuses bs where bs.tenant_id=i.tenant_id and bs.id=i.status_id and bs.category<>'DONE'))`
  if (params.sprint_id) {
    const sprint = await tx
      .selectFrom('sprints')
      .select(['id', 'state', 'version'])
      .where('id', '=', params.sprint_id)
      .where('board_id', '=', id)
      .executeTakeFirst()
    if (!sprint) throw new Problem('NOT_FOUND')
    if (sprint.state === 'CLOSED') invalid('sprint_id', 'CLOSED')
    view = sql<boolean>`(it.level in (0,-1) and exists(select from public.sprint_memberships sm where sm.tenant_id=i.tenant_id and sm.issue_id=${owner} and sm.left_at is null and sm.sprint_id=${sprint.id}::uuid))`
  }
  const visible = board.filter_id ? catalogVisible(ctx, 'status', 's') : sql<boolean>`true`
  let columns = tx
    .selectFrom('board_columns as c')
    .select(['c.id', 'c.name', 'c.name_en', 'c.wip_min', 'c.wip_max', 'c.include_subtasks'])
    .select(
      sql<
        Status[]
      >`coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'code',s.code,'name',s.name,'name_en',s.name_en,'category',s.category) order by s.position,s.id)
    from public.board_column_statuses m join public.statuses s on s.id=m.status_id and s.tenant_id=m.tenant_id
    where m.tenant_id=c.tenant_id and m.column_id=c.id and ${visible}),'[]'::jsonb)`.as('statuses'),
    )
    .where('c.board_id', '=', id)
  if (params.column_id) columns = columns.where('c.id', '=', params.column_id)
  const config = await columns.orderBy('c.position').execute()
  if (!config.length) throw new Problem('NOT_FOUND')
  const page = (column_id: string) =>
    paging(ctx, secret, 'board/' + id + '/' + board.version + '/' + source.version, { ...params, column_id })
  const first = page(config[0]!.id)
  const last = first.position<{ rank: string | null; key: string; id: string }>()
  // WIP is determined from the active visible set before applying quick filters.
  const counts = await tx
    .selectFrom('issues as i')
    .innerJoin('issue_types as it', 'it.id', 'i.type_id')
    .innerJoin('board_column_statuses as m', 'm.status_id', 'i.status_id')
    .innerJoin('board_columns as c', 'c.id', 'm.column_id')
    .leftJoin('board_ranks as r', (j) =>
      j.onRef('r.issue_id', '=', 'i.id').on('r.board_id', '=', id).onRef('r.tenant_id', '=', 'i.tenant_id'),
    )
    .where('m.board_id', '=', id)
    .where(source.contains)
    .where(issueVisible(ctx, 'i', scope))
    .groupBy('m.column_id')
    .select([
      'm.column_id',
      sql<number>`(count(*) filter(where ${view}))::int`.as('total'),
      sql<number>`(count(*) filter(where (${view}) and (${selected})))::int`.as('selected'),
      sql<number>`(count(*) filter(where (${work}) and (c.include_subtasks or it.level<>-1)))::int`.as('wip'),
    ])
    .execute()
  let cards = issueRows(tx, ctx, scope)
    .leftJoin('board_ranks as r', (j) =>
      j.onRef('r.issue_id', '=', 'i.id').on('r.board_id', '=', id).onRef('r.tenant_id', '=', 'i.tenant_id'),
    )
    .select('r.rank_value as ordering')
    .innerJoin('board_column_statuses as m', 'm.status_id', 'i.status_id')
    .where('m.board_id', '=', id)
    .where(source.contains)
    .where(view)
    .where(selected)
    .select([
      lane.as('lane'),
      (scrum
        ? sql<string | null>`(select sm.sprint_id from public.sprint_memberships sm join public.sprints sp
         on sp.tenant_id=sm.tenant_id and sp.id=sm.sprint_id where sm.tenant_id=i.tenant_id and sm.issue_id=${owner}
         and sm.left_at is null and sp.board_id=${id}::uuid)`
        : sql<null>`null::uuid`
      ).as('sprint_id'),
      sql<number | null>`i.remaining_seconds::float8`.as('remaining_seconds'),
      sql<number | null>`i.original_seconds::float8`.as('original_seconds'),
    ])
    .where(sql<boolean>`m.column_id=col.id`)
  if (last)
    cards = cards.where(sql<boolean>`(r.rank_value is null,coalesce(r.rank_value,0),i.key collate "C",i.id)>
       (${last.rank === null}::boolean,coalesce(${last.rank}::bigint,0),${last.key}::text collate "C",${last.id}::uuid)`)
  const slice = cards
    .orderBy('r.rank_value')
    .orderBy(sql`i.key collate "C"`)
    .orderBy('i.id')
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
    .orderBy('card.ordering')
    .orderBy(sql`card.key collate "C"`)
    .orderBy('card.id')
    .execute()
  const all = board.permissions.includes('board.manage')
    ? await sourceStatuses(tx, source.projects)
    : undefined
  const mapped = new Set(config.flatMap((c) => c.statuses.map((s) => s.id)))
  return {
    ...boardRef(board),
    favorite: board.favorite,
    layout: all ? layout : { ...layout, lanes: [] },
    estimate_unit: board.estimate_unit,
    parallel_sprints: board.parallel_sprints,
    quick_filters: filters.map(({ id, name, query }) => ({ ...(all && { query }), id, name })),
    ...(all &&
      !params.column_id && {
        available_statuses: all,
        unmapped_statuses: all.filter((s) => !mapped.has(s.id)),
      }),
    columns: config.map((col) => {
      const rows = cardsByColumn.flatMap(({ column_id, ...card }) => (column_id === col.id ? [card] : []))
      const parts = page(col.id).finish(rows, ({ ordering, key, id }) => ({ rank: ordering, key, id }))
      const data = parts.data.map((row) => {
        const { ordering, ...card } = row
        void ordering
        return card
      })
      const found = counts.find((c) => c.column_id === col.id)
      const wip_count = found?.wip ?? 0
      const wip_warning =
        (col.wip_min !== null && wip_count < col.wip_min) || (col.wip_max !== null && wip_count > col.wip_max)
      return {
        ...col,
        ...parts,
        data,
        count: found?.total ?? 0,
        filtered_count: found?.selected ?? 0,
        wip_count,
        wip_warning,
      }
    }),
  }
}
