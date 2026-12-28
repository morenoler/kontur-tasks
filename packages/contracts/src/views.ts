import { z } from 'zod'
import {
  id,
  tenant,
  version,
  dateTime,
  pageQuery,
  pageOf,
  errorCase,
  exampleId as uid,
  type Operation,
} from './base.js'
import { dictionary, type as issueType, person, status } from './projects.js'
import { search } from './search.js'

import { viewColumns, viewKinds, viewGroups, viewSorts, defaultLayout } from './view-layout.js'
export { defaultLayout } from './view-layout.js'
const kind = z.enum(viewKinds)
const layout = z.strictObject({
  jql: search.shape.jql.optional(),
  columns: z
    .array(z.enum(viewColumns))
    .min(1)
    .max(viewColumns.length)
    .refine((a) => new Set(a).size === a.length),
  group_by: z.enum(viewGroups),
  sort_by: z.enum(viewSorts),
  direction: z.enum(['ASC', 'DESC']),
  releases: z.boolean(),
  sprints: z.boolean(),
})
const create = z.strictObject({
  project_id: id,
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((v) => !v.includes('\0')),
  kind,
  layout,
  filter_id: id.nullable().optional(),
  visibility: z.enum(['PRIVATE', 'PROJECT']),
})
const edit = create
  .omit({ project_id: true })
  .partial()
  .extend({ personal_copy: z.boolean().optional() })
  .refine((r) => !!Object.keys(r).length)
const view = create.extend({ id, owner_id: id, version, filter_id: id.nullable(), updated_at: dateTime })
export const dimensions = ['ASSIGNEE', 'CATEGORY', 'PRIORITY', 'DUE'] as const
const layerFlag = z.enum(['true', 'false']).optional()
const range = pageQuery.extend({
  releases: layerFlag,
  sprints: layerFlag,
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  dimension: z.enum(dimensions).optional(),
  value: z.string().min(1).max(64).optional(),
})
const direct = range.extend({ kind })
const issue = z.strictObject({
  id,
  version,
  key: z.string(),
  summary: z.string(),
  assignee: person.nullable(),
  type: issueType,
  status,
  priority: dictionary,
  start_date: z.iso.date().nullable(),
  due_date: z.iso.date().nullable(),
  points: z.number().nullable(),
  blocks: z.array(id),
})
const layer = z.strictObject({
  id,
  name: z.string(),
  kind: z.enum(['SPRINT', 'RELEASE']),
  from: z.iso.date(),
  to: z.iso.date(),
})
const bucket = z.strictObject({
  dimension: z.enum(dimensions),
  value: z.string(),
  name: z.string(),
  count: z.int().nonnegative(),
})
const activity = z.strictObject({
  id,
  issue_id: id,
  key: z.string(),
  summary: z.string(),
  kind: z.string(),
  occurred_at: dateTime,
})
const results = pageOf(issue).extend({
  total: z.int().nonnegative(),
  today: z.iso.date(),
  layers: z.array(layer),
  buckets: z.array(bucket),
  events: z.array(activity),
})
export type ViewCreate = z.infer<typeof create>
export type ViewEdit = z.infer<typeof edit>
export type ViewLayout = z.infer<typeof layout>
export type ViewKind = z.infer<typeof kind>
export type ViewQuery = z.infer<typeof range>
export type ViewRecord = z.infer<typeof view>
export type ViewIssue = z.infer<typeof issue>
export type ViewItems = z.infer<typeof results>
export type ViewBucket = z.infer<typeof bucket>
export type ViewLayer = z.infer<typeof layer>
const path = tenant + '/views',
  item = path + '/{id}',
  project = tenant + '/projects/{id}',
  scope = 'project'
const example: ViewCreate = {
  project_id: uid,
  name: 'Задачи на месяц',
  visibility: 'PRIVATE',
  kind: 'CALENDAR',
  layout: defaultLayout,
}
const saved: ViewRecord = {
  ...example,
  id: uid,
  version: 1,
  owner_id: uid,
  updated_at: '2027-01-25T12:00:00Z',
  filter_id: null,
}
const period = { from: '2027-01-25', to: '2027-02-07' }
const empty = {
  data: [],
  has_more: false,
  next_cursor: null,
  total: 0,
  today: period.from,
  layers: [],
  buckets: [],
  events: [],
}
const missing = errorCase(404, 'NOT_FOUND')
export const viewOperations: Operation[] = [
  {
    id: 'view.list',
    scope,
    method: 'GET',
    path: project + '/views',
    summary: 'Доступные представления проекта',
    query: pageQuery,
    response: pageOf(view),
    examples: [{ result: { data: [saved], next_cursor: null, has_more: false } }, missing],
  },
  {
    id: 'view.create',
    scope,
    method: 'POST',
    path,
    summary: 'Сохранить личное или общее представление',
    request: create,
    response: view,
    status: 201,
    examples: [{ body: example, result: saved }, errorCase(403, 'FORBIDDEN')],
  },
  {
    id: 'view.get',
    scope,
    method: 'GET',
    path: item,
    summary: 'Параметры представления',
    response: view,
    examples: [{ result: saved }, missing],
  },
  {
    id: 'view.edit',
    scope,
    method: 'PATCH',
    path: item,
    match: true,
    summary: 'Обновить конфигурацию или сохранить личную копию',
    request: edit,
    response: view,
    examples: [
      { body: { name: 'Неделя' }, result: { ...saved, name: 'Неделя', version: 2 } },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
  {
    id: 'view.delete',
    scope,
    method: 'DELETE',
    path: item,
    match: true,
    status: 204,
    summary: 'Удалить представление',
    examples: [{}, missing],
  },
  {
    id: 'view.items',
    scope,
    method: 'GET',
    path: item + '/items',
    query: range,
    summary: 'Задачи и сводка сохранённого представления с текущими правами',
    response: results,
    examples: [{ query: period, result: empty }, missing],
  },
  {
    id: 'view.project',
    scope,
    method: 'GET',
    path: project + '/view-items',
    query: direct,
    summary: 'Открыть стандартное представление проекта',
    response: results,
    examples: [{ query: { ...period, kind: 'TIMELINE' }, result: empty }, missing],
  },
]
