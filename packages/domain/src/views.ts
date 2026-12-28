import { sql } from 'kysely'
import type { PageQuery } from '../../contracts/src/access.js'
import type { ViewCreate, ViewEdit, ViewRecord } from '../../contracts/src/views.js'
import type { Tx } from '../../db/src/index.js'
import type { StoredView } from '../../db/src/view-schema.js'
import { lockAccess, invalidateAccess } from './access.js'
import { audit } from './audit.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { filterVisible } from './filter-access.js'
import { getFilter } from './filters.js'
import { lockProject } from './issues.js'
import { paging } from './members.js'
import { projectVisible, requireProject } from './permissions.js'
import { prepareSearch } from './search.js'

function scoped(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('saved_views as v')
    .innerJoin('projects as p', 'p.id', 'v.project_id')
    .selectAll('v')
    .where('v.tenant_id', '=', ctx.tenant_id)
    .where(projectVisible(ctx, 'p'))
    .where(sql<boolean>`(v.visibility='PROJECT' or v.owner_id=${ctx.user_id}::uuid)`)
    .where(sql<boolean>`(v.filter_id is null or exists(select from public.filters saved
      where saved.tenant_id=v.tenant_id and saved.id=v.filter_id and ${filterVisible(ctx, 'saved')}))`)
}
function present(row: StoredView): ViewRecord {
  const { id, version, name, kind, layout, project_id, owner_id, filter_id, visibility, updated_at } = row
  return {
    id,
    version: Number(version),
    name,
    kind,
    layout,
    project_id,
    owner_id,
    filter_id,
    visibility,
    updated_at: updated_at.toISOString(),
  }
}
export async function getView(tx: Tx, ctx: Context, id: string, lock = false) {
  const q = scoped(tx, ctx).where('v.id', '=', id)
  const row = await (lock ? q.forUpdate('v') : q).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return present(row)
}
export async function listViews(tx: Tx, ctx: Context, secret: string, project_id: string, query: PageQuery) {
  await requireProject(tx, ctx, project_id)
  const page = paging(ctx, secret, 'views/' + project_id, query)
  const position = page.position<{ name: string; id: string }>()
  let q = scoped(tx, ctx).where('v.project_id', '=', project_id)
  if (position) q = q.where(sql<boolean>`(v.name,v.id)>(${position.name},${position.id}::uuid)`)
  const rows = await q
    .orderBy('v.name')
    .orderBy('v.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(present), ({ id, name }) => ({ id, name }))
}
async function validate(tx: Tx, ctx: Context, input: ViewCreate) {
  const { project_id, filter_id, visibility, layout } = input
  if (filter_id && layout.jql) invalid('layout.jql', 'AMBIGUOUS_FILTER')
  const scope = await requireProject(
    tx,
    ctx,
    project_id,
    visibility === 'PROJECT' ? 'project.configure' : 'project.view',
  )
  if (scope.archived_at) throw new Problem('CONFLICT')
  await lockProject(tx, ctx, project_id)
  const jql = filter_id ? (await getFilter(tx, ctx, filter_id)).jql : layout.jql
  if (jql) await prepareSearch(tx, ctx, jql)
  return { ...input, filter_id: filter_id ?? null }
}
async function log(tx: Tx, ctx: Context, action: string, row: StoredView) {
  const { kind, project_id, visibility } = row
  await audit(tx, ctx, {
    action: 'view.' + action,
    target_type: 'view',
    target_id: row.id,
    changes: { kind, project_id, visibility },
  })
  return present(row)
}
export async function createView(tx: Tx, ctx: Context, data: ViewCreate) {
  await lockAccess(tx, ctx)
  const input = await validate(tx, ctx, data)
  const row = await tx
    .insertInto('saved_views')
    .values({ ...input, tenant_id: ctx.tenant_id, owner_id: ctx.user_id })
    .returningAll()
    .executeTakeFirstOrThrow()
  return log(tx, ctx, 'created', row)
}
export async function editView(tx: Tx, ctx: Context, id: string, changes: ViewEdit, version?: number) {
  await lockAccess(tx, ctx)
  const old = await getView(tx, ctx, id, true)
  checkVersion(old.version, version)
  const copy = old.owner_id !== ctx.user_id || !!changes.personal_copy
  const data: ViewCreate = {
    name: changes.name ?? old.name,
    project_id: old.project_id,
    kind: changes.kind ?? old.kind,
    layout: changes.layout ?? old.layout,
    visibility: copy ? 'PRIVATE' : (changes.visibility ?? old.visibility),
    filter_id: changes.filter_id === undefined ? old.filter_id : changes.filter_id,
  }
  if (copy) return createView(tx, ctx, data)
  const input = await validate(tx, ctx, data)
  const row = await tx
    .updateTable('saved_views')
    .set({ ...input, version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  if (old.visibility === 'PROJECT') await invalidateAccess(tx, ctx)
  return log(tx, ctx, 'updated', row)
}
export async function deleteView(tx: Tx, ctx: Context, id: string, version?: number) {
  await lockAccess(tx, ctx)
  const current = await getView(tx, ctx, id, true)
  if (current.owner_id !== ctx.user_id) throw new Problem('FORBIDDEN')
  checkVersion(current.version, version)
  await lockProject(tx, ctx, current.project_id)
  const row = await tx.deleteFrom('saved_views').where('id', '=', id).returningAll().executeTakeFirstOrThrow()
  if (current.visibility === 'PROJECT') await invalidateAccess(tx, ctx)
  await log(tx, ctx, 'deleted', row)
}
