import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {
  DashboardGrant,
  DashboardInput,
  DashboardSummary,
  DashboardUpdate,
  DashboardWidget,
} from '../../contracts/src/dashboards.js'
import type { Context } from './context.js'
import { checkVersion, Problem, invalid } from './errors.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { requireProject } from './permissions.js'
import { invalidateAccess, lockAccess, validateUsers } from './access.js'
import {
  rawWidgets,
  visibleDashboard,
  widgetData,
  checkWidgetSource,
  canReadSource,
  getDashboard,
} from './dashboard-read.js'

async function record(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number,
  kind: 'created' | 'updated' | 'deleted' | 'shared',
) {
  const action = 'dashboard.' + kind
  await audit(tx, ctx, { target_type: 'dashboard', target_id: id, action })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'dashboard',
    aggregate_id: id,
    aggregate_version: version,
    event_type: action,
    correlation_id: ctx.trace_id,
  })
}

type Share = Pick<DashboardSummary, 'visibility' | 'project_id'>
async function validateSharing(
  tx: Tx,
  ctx: Context,
  { visibility, project_id }: Share,
  grants: DashboardGrant[],
) {
  if ((visibility === 'PROJECT') !== !!project_id) invalid('project_id')
  if (visibility !== 'SHARED' && grants.length) invalid('grants')
  if (project_id) await requireProject(tx, ctx, project_id, 'project.configure')
  if (grants.some((g) => g.subject_id === ctx.user_id)) invalid('grants', 'OWNER')
  await validateUsers(
    tx,
    grants.map((g) => g.subject_id),
    'grants',
    false,
  )
}
async function setGrants(tx: Tx, ctx: Context, id: string, grants: DashboardGrant[]) {
  await tx.deleteFrom('dashboard_grants').where('dashboard_id', '=', id).execute()
  if (grants.length)
    await tx
      .insertInto('dashboard_grants')
      .values(grants.map((g) => ({ ...g, dashboard_id: id, tenant_id: ctx.tenant_id })))
      .execute()
}
async function setWidgets(
  tx: Tx,
  ctx: Context,
  id: string,
  widgets: NonNullable<DashboardUpdate['widgets']>,
) {
  const current = new Map((await rawWidgets(tx, id)).map((w) => [w.id, w]))
  // An ID can only identify one of this panel's existing slots, once.
  function take(widgetId: string) {
    const row = current.get(widgetId)
    if (!row) invalid('widgets', 'INVALID_REFERENCE')
    current.delete(widgetId)
    return row
  }
  const rows = []
  for (const widget of widgets) {
    let data: DashboardWidget
    let previous: string | undefined
    if ('restricted' in widget) {
      previous = widget.id
      const existing = take(previous)
      data = { ...widgetData(existing), width: widget.width, height: widget.height }
    } else {
      const { existing_id, ...values } = widget
      previous = existing_id
      if (previous && !(await canReadSource(tx, ctx, widgetData(take(previous)))))
        invalid('widgets', 'INVALID_REFERENCE')
      const n = widget.type === 'MATRIX' ? 2 : ['BAR', 'LINE', 'PIE'].includes(widget.type) ? 1 : 0
      if (widget.group_fields.length !== n) invalid('group_fields', 'INVALID_DIMENSION')
      await checkWidgetSource(tx, ctx, widget)
      data = values
    }
    const { period, days, overdue, filter_jql, ...props } = data
    rows.push({
      ...props,
      id: previous ?? randomUUID(),
      position: rows.length,
      filter_jql: filter_jql ?? null,
      settings: { period, days, overdue },
      dashboard_id: id,
      tenant_id: ctx.tenant_id,
    })
  }
  await tx.deleteFrom('dashboard_widgets').where('dashboard_id', '=', id).execute()
  if (rows.length) await tx.insertInto('dashboard_widgets').values(rows).execute()
}

async function duplicate(tx: Tx, ctx: Context, id: string) {
  const source = await getDashboard(tx, ctx, id)
  const widgets = source.widgets
    .filter((widget): widget is DashboardWidget & { id: string } => !('restricted' in widget))
    .map(({ id: _id, ...data }) => data)
  return { visibility: 'PRIVATE' as const, project_id: null, widgets, grants: [] }
}
export async function createDashboard(tx: Tx, ctx: Context, input: DashboardInput) {
  if (ctx.role === 'guest' && !('copy_from_id' in input)) throw new Problem('FORBIDDEN')
  const {
    visibility,
    project_id,
    grants = [],
    widgets,
  } = 'copy_from_id' in input ? await duplicate(tx, ctx, input.copy_from_id) : input
  await validateSharing(tx, ctx, { visibility, project_id }, grants)
  const row = await tx
    .insertInto('dashboards')
    .values({ tenant_id: ctx.tenant_id, owner_id: ctx.user_id, name: input.name, visibility, project_id })
    .returning('id')
    .executeTakeFirstOrThrow()
  await setWidgets(tx, ctx, row.id, widgets)
  if (grants.length) await setGrants(tx, ctx, row.id, grants)
  await record(tx, ctx, row.id, 1, 'created')
  return getDashboard(tx, ctx, row.id)
}
export async function updateDashboard(
  tx: Tx,
  ctx: Context,
  id: string,
  input: DashboardUpdate,
  version?: number,
) {
  const sharing =
    input.grants !== undefined || input.visibility !== undefined || input.project_id !== undefined
  if (sharing) await lockAccess(tx, ctx)
  const row = await visibleDashboard(tx, ctx, id, true)
  if (row.project_id) await requireProject(tx, ctx, row.project_id, 'project.configure')
  if (row.role === 'VIEW' || (sharing && row.role !== 'OWNER')) throw new Problem('FORBIDDEN')
  checkVersion(row.version, version)
  const visibility = input.visibility ?? row.visibility
  const project_id = input.project_id === undefined ? row.project_id : input.project_id
  if (sharing) {
    if (row.is_default && (visibility !== 'PROJECT' || project_id !== row.project_id))
      invalid('visibility', 'DEFAULT_PROJECT')
    const grants =
      input.grants ?? (visibility === 'SHARED' ? ((await getDashboard(tx, ctx, id)).grants ?? []) : [])
    await validateSharing(tx, ctx, { visibility, project_id }, grants)
    await setGrants(tx, ctx, id, grants)
    await invalidateAccess(tx, ctx)
  }
  if (input.widgets) await setWidgets(tx, ctx, id, input.widgets)
  const next = row.version + 1
  await tx
    .updateTable('dashboards')
    .set({
      visibility,
      project_id,
      name: input.name ?? row.name,
      version: next,
      updated_at: sql<Date>`clock_timestamp()`,
    })
    .where('id', '=', id)
    .execute()
  await record(tx, ctx, id, next, sharing ? 'shared' : 'updated')
  return getDashboard(tx, ctx, id)
}
export async function deleteDashboard(tx: Tx, ctx: Context, id: string, version?: number) {
  await lockAccess(tx, ctx)
  const row = await visibleDashboard(tx, ctx, id, true)
  if (row.project_id) await requireProject(tx, ctx, row.project_id, 'project.configure')
  if (row.role !== 'OWNER' || row.is_default) throw new Problem('FORBIDDEN')
  checkVersion(row.version, version)
  await tx.deleteFrom('dashboards').where('id', '=', id).execute()
  await invalidateAccess(tx, ctx)
  await record(tx, ctx, id, row.version + 1, 'deleted')
}
