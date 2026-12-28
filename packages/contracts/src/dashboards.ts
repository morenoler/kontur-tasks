import { z } from 'zod'
import {
  id,
  version,
  tenant,
  exampleId as uid,
  pageQuery,
  pageOf,
  errorCase,
  type Operation,
} from './base.js'
import { filterGrants } from './search.js'
import { periodKind, metric, groups } from './analytics.js'

const name = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((v) => !/[\p{Cc}]/u.test(v))
const layout = z.strictObject({ width: z.int().min(1).max(12), height: z.int().min(1).max(8) })
const widget = layout.extend({
  title: name,
  type: z.enum(['NUMBER', 'TABLE', 'ACTIVITY', 'BAR', 'LINE', 'PIE', 'MATRIX']),
  source_type: z.enum(['PROJECT', 'BOARD', 'FILTER']),
  source_id: id,
  metric,
  group_fields: groups,
  period: periodKind,
  days: z.int().min(1).max(3660),
  filter_jql: z.string().trim().min(1).max(8192).optional(),
  overdue: z.boolean().optional(),
})
const restricted = layout.extend({ id, restricted: z.literal(true) })
const props = z.strictObject({
  name,
  project_id: id.nullable(),
  visibility: z.enum(['PRIVATE', 'SHARED', 'PROJECT']),
})
const brief = props.extend({
  id,
  owner_id: id,
  version,
  role: z.enum(['VIEW', 'EDIT', 'OWNER']),
  is_default: z.boolean(),
})
const sharing = filterGrants.shape.grants
const dashboard = brief.extend({
  widgets: z.array(z.union([widget.extend({ id }), restricted])),
  grants: sharing.optional(),
})
const review = z.strictObject({
  sources: z.array(widget.pick({ source_type: true, source_id: true, filter_jql: true })).max(24),
})
const reviewed = z.strictObject({ current: dashboard, allowed: z.array(z.boolean()).max(24) })
const create = z.union([
  props.extend({ widgets: z.array(widget).max(24), grants: sharing.optional() }),
  z.strictObject({ copy_from_id: id, name }),
])
const update = props
  .partial()
  .extend({
    widgets: z
      .array(z.union([widget.extend({ existing_id: id.optional() }), restricted]))
      .max(24)
      .optional(),
    grants: sharing.optional(),
  })
  .refine((v) => Object.keys(v).length > 0)
const list = pageQuery.extend({ project_id: id.optional() })
export type DashboardInput = z.infer<typeof create>
export type LayoutReview = z.infer<typeof review>
export type ReviewedLayout = z.infer<typeof reviewed>
export type DashboardUpdate = z.infer<typeof update>
export type DashboardList = z.infer<typeof list>
export type Dashboard = z.infer<typeof dashboard>
export type DashboardSummary = z.infer<typeof brief>
export type DashboardWidget = z.infer<typeof widget>
export type DashboardGrant = z.infer<typeof sharing>[number]
const path = tenant + '/dashboards'
const item = path + '/{id}'
const common = { scope: 'organization' } as const
const sample = { name: 'Мои задачи', project_id: null, visibility: 'PRIVATE' }
const row = { ...sample, id: uid, version: 1, owner_id: uid, role: 'OWNER', is_default: false }
const result = { ...row, widgets: [], grants: [] }
const missing = errorCase(404, 'NOT_FOUND')
export const dashboardOperations: Operation[] = [
  {
    ...common,
    id: 'dashboard.list',
    method: 'GET',
    path,
    query: list,
    response: pageOf(brief),
    summary: 'Перечислить доступные панели',
    examples: [{ result: { data: [row], has_more: false, next_cursor: null } }, missing],
  },
  {
    ...common,
    id: 'dashboard.get',
    method: 'GET',
    path: item,
    response: dashboard,
    summary: 'Открыть доступную часть макета панели',
    examples: [{ result }, missing],
  },
  {
    ...common,
    id: 'dashboard.create',
    method: 'POST',
    path,
    request: create,
    response: dashboard,
    status: 201,
    summary: 'Создать панель или приватную копию доступных виджетов',
    examples: [{ body: { ...sample, widgets: [] }, result }, missing],
  },
  {
    ...common,
    id: 'dashboard.review',
    method: 'POST',
    path: item + '/review',
    read: true,
    request: review,
    response: reviewed,
    summary: 'Сверить версию панели и доступ редактора к источникам черновика без изменения раскладки',
    examples: [{ body: { sources: [] }, result: { current: result, allowed: [] } }, missing],
  },
  {
    ...common,
    id: 'dashboard.update',
    method: 'PUT',
    path: item,
    request: update,
    response: dashboard,
    match: true,
    summary: 'Сохранить макет или изменить доступ к панели',
    examples: [
      { body: { name: 'Обзор' }, result: { ...result, name: 'Обзор', version: 2 } },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
  {
    ...common,
    id: 'dashboard.delete',
    method: 'DELETE',
    path: item,
    status: 204,
    match: true,
    summary: 'Удалить свою панель',
    examples: [{ status: 204 }, missing],
  },
]
