import { sql, type RawBuilder } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ReportQuery } from '../../contracts/src/reports.js'
import { boardSource, matchQuery, requireBoard } from './board-source.js'
import type { Context } from './context.js'
import { invalid } from './errors.js'
import { requireFeature } from './features.js'
import { getFilter } from './filters.js'
import { requireProject } from './permissions.js'
import { readSprint, type SprintBoard } from './sprint-read.js'

type SourceId = Pick<ReportQuery, 'source_type' | 'source_id'> & { report?: unknown }
export async function sourceAccess(tx: Tx, ctx: Context, source: SourceId) {
  if (source.report === 'DELIVERY') await requireFeature(tx, ctx, 'INTEGRATIONS')
  const id = source.source_id
  switch (source.source_type) {
    case 'SPRINT': {
      const { board, sprint } = await readSprint(tx, ctx, id)
      return { board, name: sprint.name }
    }
    case 'BOARD': {
      const board = await requireBoard(tx, ctx, id)
      return { board, name: board.name }
    }
    case 'FILTER': {
      const filter = await getFilter(tx, ctx, id)
      return { name: filter.name, jql: filter.jql }
    }
    case 'PROJECT': {
      await requireProject(tx, ctx, id)
      const row = await tx
        .selectFrom('projects')
        .select('name')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
      return { name: row.name }
    }
  }
}
async function quickFilters(
  tx: Tx,
  ctx: Context,
  ids: string[],
  board: SprintBoard | undefined,
  instant: string,
) {
  if (!ids.length) return []
  if (!board) invalid('filters.quick_filter_ids')
  const rules = await tx
    .selectFrom('board_quick_filters')
    .select('query')
    .where('board_id', '=', board.id)
    .where('id', 'in', ids)
    .execute()
  if (rules.length !== ids.length) invalid('filters.quick_filter_ids', 'UNAVAILABLE')
  const predicates: RawBuilder<boolean>[] = []
  for (const rule of rules) predicates.push(await matchQuery(tx, ctx, rule.query, instant))
  return predicates
}
export async function scopeReport(tx: Tx, ctx: Context, query: ReportQuery, instant: string) {
  const { source_type: kind, source_id: id, report, filters } = query
  const { name, board, jql } = await sourceAccess(tx, ctx, query)
  if (['CONTROL', 'FLOW'].includes(report) && kind !== 'BOARD') invalid('source_type', 'BOARD_REQUIRED')
  if (['EPIC', 'RELEASE', 'DELIVERY'].includes(report) && kind !== 'PROJECT')
    invalid('source_type', 'PROJECT_REQUIRED')
  if (['QUEUE', 'CUSTOM'].includes(report) && kind === 'SPRINT') invalid('source_type')
  if (report === 'DELIVERY' && filters) invalid('filters')
  const historical = kind === 'SPRINT' || report === 'VELOCITY'
  if ((report === 'SPRINT' && kind !== 'SPRINT') || (report === 'VELOCITY' && !board))
    invalid('source_type', 'SPRINT_OR_BOARD_REQUIRED')
  const clauses = await quickFilters(tx, ctx, filters?.quick_filter_ids ?? [], board, instant)
  if (filters?.jql) clauses.push(await matchQuery(tx, ctx, filters.jql, instant))
  if (!historical) {
    if (kind === 'PROJECT') clauses.push(sql<boolean>`i.project_id=${id}::uuid`)
    if (jql) clauses.push(await matchQuery(tx, ctx, jql, instant))
    if (board) {
      const source = await boardSource(tx, ctx, board, instant)
      clauses.push(source.contains)
      if (!['CONTROL', 'FLOW'].includes(report))
        clauses.push(
          sql<boolean>`exists(select from public.board_column_statuses m
       where m.tenant_id=i.tenant_id and m.status_id=i.status_id and m.board_id=${board.id}::uuid)`,
        )
      if (board.kind === 'KANBAN')
        clauses.push(sql<boolean>`not exists(select from public.board_ranks r
       where r.tenant_id=i.tenant_id and r.board_id=${board.id}::uuid and r.issue_id=i.id and r.in_backlog)`)
      if (board.kind === 'SCRUM')
        clauses.push(sql<boolean>`exists(
        select from public.sprint_memberships m join public.sprints s on s.tenant_id=m.tenant_id and s.id=m.sprint_id
        where m.tenant_id=i.tenant_id and m.left_at is null and s.board_id=${board.id}::uuid
        and s.state='ACTIVE' and m.issue_id=case when it.level=-1 then i.parent_id else i.id end)`)
    }
  }
  return {
    historical,
    name,
    unit: query.unit ?? board?.estimate_unit ?? 'COUNT',
    contains: clauses.length ? sql<boolean>`(${sql.join(clauses, sql` and `)})` : sql<boolean>`true`,
  }
}
export type ReportScope = Awaited<ReturnType<typeof scopeReport>>
