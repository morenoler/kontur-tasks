import { sql, type RawBuilder } from 'kysely'
import type {} from '../../db/src/m1-schema.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import type { BoardRef } from '../../contracts/src/boards.js'
import { filterVisible } from './filter-access.js'
import { getFilter } from './filters.js'
import { Problem } from './errors.js'
import { requireProject, projectVisible } from './permissions.js'
import { selectedIssues } from './search.js'
import { paging } from './members.js'

type Source = { home_project_id: string; project_id: string | null; filter_id: string | null }
export function boardFilterVisible(ctx: Context) {
  return sql<boolean>`(b.filter_id is null or exists (
    select from public.filters saved where saved.tenant_id=b.tenant_id and saved.id=b.filter_id and ${filterVisible(ctx, 'saved')}
 ))`
}
function boards(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('boards as b')
    .innerJoin('projects as p', 'p.id', 'b.home_project_id')
    .where(projectVisible(ctx, 'p'))
    .where(boardFilterVisible(ctx))
}
export async function requireBoard(tx: Tx, ctx: Context, id: string, action = 'project.view') {
  const row = await boards(tx, ctx)
    .selectAll('b')
    .select([
      'p.archived_at',
      sql<boolean>`exists(select from public.favorites f where f.tenant_id=b.tenant_id
      and f.board_id=b.id and f.user_id=${ctx.user_id}::uuid)`.as('favorite'),
    ])
    .where('b.id', '=', id)
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  const grant = await requireProject(tx, ctx, row.home_project_id, action)
  return { ...row, permissions: grant.permissions }
}
export function boardRef(row: Omit<BoardRef, 'version'> & { version: string }): BoardRef {
  const { id, name, version, kind, is_primary, project_id, home_project_id, filter_id } = row
  return { id, name, kind, version: Number(version), is_primary, project_id, home_project_id, filter_id }
}
export async function boardList(
  tx: Tx,
  ctx: Context,
  secret: string,
  project: string,
  query: { limit?: number; cursor?: string },
) {
  await requireProject(tx, ctx, project)
  const page = paging(ctx, secret, 'project-boards/' + project, query)
  const last = page.position<{ is_primary: boolean; id: string }>()
  let result = boards(tx, ctx).selectAll('b').where('b.home_project_id', '=', project)
  if (last)
    result = result.where(
      sql<boolean>`(not b.is_primary,b.id)>(${!last.is_primary}::boolean,${last.id}::uuid)`,
    )
  const list = await result
    .orderBy('b.is_primary', 'desc')
    .orderBy('b.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(list.map(boardRef), ({ is_primary, id }) => ({ is_primary, id }))
}
export async function matchQuery(tx: Tx, ctx: Context, query: string, instant: string) {
  const selected = await selectedIssues(tx, ctx, query, instant)
  return sql<boolean>`i.id in (select hit.id from (${selected}) hit)`
}
export async function boardSource(tx: Tx, ctx: Context, board: Source, instant: string) {
  if (!board.filter_id) {
    return {
      version: 0,
      contains: sql<boolean>`i.project_id=${board.project_id}::uuid`,
      projects: sql`select ${board.project_id}::uuid`,
    }
  }
  const filter = await getFilter(tx, ctx, board.filter_id)
  try {
    const selection = await selectedIssues(tx, ctx, filter.jql, instant)
    return {
      version: filter.version,
      contains: sql<boolean>`i.id in (select hits.id from (${selection}) hits)`,
      projects: sql`select distinct hits.project_id from (${selection}) hits union select ${board.home_project_id}::uuid`,
    }
  } catch (error) {
    if (error instanceof Problem && error.status === 422) throw new Problem('NOT_FOUND')
    throw error
  }
}
export async function sourceStatuses(tx: Tx, projects: RawBuilder<unknown>) {
  return tx
    .selectFrom('statuses as s')
    .select(['s.id', 's.name', 's.name_en', 's.code', 's.category'])
    .where('s.active', '=', true)
    .where(
      sql<boolean>`exists(select from public.project_statuses ps where ps.tenant_id=s.tenant_id
     and ps.status_id=s.id and ps.project_id in (${projects}))`,
    )
    .orderBy('s.position')
    .orderBy('s.id')
    .execute()
}
export async function configurationStatuses(
  tx: Tx,
  ctx: Context,
  home_project_id: string,
  filter_id: string | null,
) {
  await requireProject(tx, ctx, home_project_id, 'board.manage')
  const source = await boardSource(
    tx,
    ctx,
    { home_project_id, project_id: filter_id ? null : home_project_id, filter_id },
    new Date().toISOString(),
  )
  return { statuses: await sourceStatuses(tx, source.projects) }
}
