import { sql, type ColumnType, type Generated, type Selectable } from 'kysely'
import type { Tx, DB } from '../../db/src/index.js'
import type {
  Dashboard,
  DashboardList,
  DashboardGrant,
  DashboardSummary,
  DashboardWidget,
  LayoutReview,
  ReviewedLayout,
} from '../../contracts/src/dashboards.js'
import type { Context } from './context.js'
import { paging } from './members.js'
import { Problem } from './errors.js'
import { sourceAccess } from './report-source.js'
import { matchQuery } from './board-source.js'

type RecordRow = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
}
type Contents = Pick<DashboardSummary, 'name' | 'visibility' | 'project_id'>
declare module '../../db/src/index.js' {
  interface DB {
    dashboards: RecordRow &
      Contents & {
        owner_id: string
        is_default: Generated<boolean>
        created_at: Generated<Date>
        updated_at: Generated<Date>
      }
    dashboard_grants: RecordRow & DashboardGrant & { dashboard_id: string }
    dashboard_widgets: RecordRow &
      Omit<DashboardWidget, 'filter_jql' | 'period' | 'days' | 'overdue'> & {
        dashboard_id: string
        position: number
        filter_jql: string | null
        settings: Pick<DashboardWidget, 'period' | 'days' | 'overdue'>
      }
  }
}
export type Widget = Selectable<DB['dashboard_widgets']>
type Role = DashboardSummary['role']
function accessible(tx: Tx, ctx: Context) {
  // Being the original owner must not keep a project layout writable after
  // an archive or a change to the project's permission scheme.
  const role = sql<Role>`case
  when d.visibility='PROJECT' and pm.user_id is null then null
  when d.visibility='PROJECT' and (
    p.archived_at is not null or pm.role='guest' or 'project.configure'=any(pm.denies)
    or (pm.role<>'project_admin' and not ('project.configure'=any(pm.allows)))
  ) then 'VIEW'
  when d.owner_id=${ctx.user_id}::uuid then 'OWNER'
  when d.visibility='PROJECT' then 'EDIT'
  when d.visibility='SHARED' then g.role end`
  return tx
    .selectFrom('dashboards as d')
    .leftJoin('projects as p', 'p.id', 'd.project_id')
    .leftJoin('dashboard_grants as g', (j) =>
      j.onRef('g.dashboard_id', '=', 'd.id').on('g.subject_id', '=', ctx.user_id),
    )
    .leftJoin('project_access as pm', (j) =>
      j.onRef('pm.project_id', '=', 'd.project_id').on('pm.user_id', '=', ctx.user_id),
    )
    .where('d.tenant_id', '=', ctx.tenant_id)
    .where(sql<boolean>`(${role}) is not null`)
    .select([
      'd.id',
      'd.owner_id',
      'd.name',
      'd.project_id',
      'd.visibility',
      'd.is_default',
      sql<number>`d.version::float8`.as('version'),
      role.as('role'),
    ])
}
export async function visibleDashboard(tx: Tx, ctx: Context, id: string, lock = false) {
  let query = accessible(tx, ctx).where('d.id', '=', id)
  if (lock) query = query.forUpdate('d')
  const current = await query.executeTakeFirst()
  if (!current) throw new Problem('NOT_FOUND')
  return current
}
export async function listDashboards(tx: Tx, ctx: Context, secret: string, query: DashboardList) {
  const page = paging(ctx, secret, 'dashboards', query)
  const after = page.position<{ id: string; name: string }>()
  let rows = accessible(tx, ctx).where('p.archived_at', 'is', null)
  if (query.project_id) rows = rows.where('d.project_id', '=', query.project_id)
  if (after) rows = rows.where(sql<boolean>`(d.name,d.id)>(${after.name},${after.id}::uuid)`)
  const found = await rows
    .orderBy('d.name')
    .orderBy('d.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(found, (r) => ({ id: r.id, name: r.name }))
}
export function rawWidgets(tx: Tx, id: string) {
  return tx
    .selectFrom('dashboard_widgets')
    .selectAll()
    .where('dashboard_id', '=', id)
    .orderBy('position')
    .execute()
}
export function widgetData(w: Widget): DashboardWidget {
  const { title, type, source_type, source_id, metric, group_fields, width, height, filter_jql, settings } = w
  return {
    title,
    type,
    source_type,
    source_id,
    metric,
    group_fields,
    width,
    height,
    ...settings,
    ...(filter_jql && { filter_jql }),
  }
}
export async function checkWidgetSource(tx: Tx, ctx: Context, widget: LayoutReview['sources'][number]) {
  await sourceAccess(tx, ctx, widget)
  if (widget.filter_jql) await matchQuery(tx, ctx, widget.filter_jql, new Date().toISOString())
}
export async function canReadSource(tx: Tx, ctx: Context, source: LayoutReview['sources'][number]) {
  try {
    await checkWidgetSource(tx, ctx, source)
    return true
  } catch (error) {
    if (!(error instanceof Problem) || ![403, 404, 422].includes(error.status)) throw error
    return false
  }
}
export async function reviewLayout(
  tx: Tx,
  ctx: Context,
  id: string,
  input: LayoutReview,
): Promise<ReviewedLayout> {
  const current = await getDashboard(tx, ctx, id)
  if (current.role === 'VIEW') throw new Problem('FORBIDDEN')
  const allowed: boolean[] = []
  for (const source of input.sources) allowed.push(await canReadSource(tx, ctx, source))
  return { current, allowed }
}
export async function getDashboard(tx: Tx, ctx: Context, id: string): Promise<Dashboard> {
  const row = await visibleDashboard(tx, ctx, id)
  const widgets: Dashboard['widgets'] = []
  for (const raw of await rawWidgets(tx, id)) {
    const widget = widgetData(raw)
    if (await canReadSource(tx, ctx, widget)) {
      widgets.push({ ...widget, id: raw.id })
    } else {
      // The title, query and even the kind of source can reveal private project information.
      widgets.push({ restricted: true, id: raw.id, width: raw.width, height: raw.height })
    }
  }
  const grants =
    row.role === 'OWNER'
      ? await tx
          .selectFrom('dashboard_grants')
          .select(['subject_id', 'role'])
          .where('dashboard_id', '=', id)
          .orderBy('subject_id')
          .execute()
      : undefined
  return { ...row, widgets, grants }
}
