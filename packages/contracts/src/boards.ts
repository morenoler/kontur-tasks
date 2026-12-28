import { z } from 'zod'
import { boardKinds } from './templates.js'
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
import { status } from './projects.js'
import { exampleIssue, issue } from './issues.js'
const kind = z.enum(boardKinds)
const estimate = z.enum(['POINTS', 'SECONDS', 'COUNT'])
const group = z.enum(['NONE', 'ASSIGNEE', 'EPIC', 'QUERY'])
const colors = z.enum(['NONE', 'PRIORITY', 'TYPE', 'ASSIGNEE'])
const cardField = z.enum([
  'type',
  'priority',
  'assignee',
  'due_date',
  'labels',
  'points',
  'remaining_seconds',
])
const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((v) => !v.includes('\0'))
const query = z
  .string()
  .trim()
  .min(1)
  .max(8192)
  .refine((v) => !v.includes('\0'))
const rule = z.strictObject({ name, query })
const layout = z.strictObject({
  backlog: z.boolean().default(false),
  swimlanes: group.default('NONE'),
  lanes: z.array(rule).max(16).default([]),
  card_fields: z.array(cardField).max(7).default(['type', 'priority', 'assignee', 'due_date']),
  color_by: colors.default('NONE'),
})
export const defaultLayout = layout.parse({})
const wip = {
  wip_min: z.int().min(0).max(2147483647).nullable().default(null),
  wip_max: z.int().min(0).max(2147483647).nullable().default(null),
  include_subtasks: z.boolean().default(true),
}
const ref = z.strictObject({
  id,
  version,
  name,
  kind,
  project_id: id.nullable(),
  home_project_id: id,
  filter_id: id.nullable(),
  is_primary: z.boolean(),
})
const quick = rule.extend({ id: id.optional() })
export const boardInput = z.strictObject({
  name,
  kind,
  project_id: id.nullable().default(null),
  home_project_id: id.optional(),
  filter_id: id.nullable().default(null),
  estimate_unit: estimate.default('POINTS'),
  parallel_sprints: z.boolean().default(false),
  layout: layout.default(defaultLayout),
  columns: z
    .array(
      z.strictObject({
        id: id.optional(),
        name,
        name_en: name.optional(),
        status_ids: z.array(id).max(200),
        ...wip,
      }),
    )
    .min(2)
    .max(32),
  quick_filters: z.array(quick).max(24).default([]),
})
export type BoardInput = z.infer<typeof boardInput>
export type BoardLayout = z.infer<typeof layout>
export type BoardRef = z.infer<typeof ref>
export const boardQuery = pageQuery.extend({
  column_id: id.optional(),
  sprint_id: id.optional(),
  view: z.enum(['BOARD', 'BACKLOG']).optional(),
  quick_filter_ids: z.union([z.string().max(900), z.array(id).max(24)]).optional(),
  group_by: group.or(z.literal('VERSION')).optional(),
  q: z
    .string()
    .trim()
    .max(255)
    .refine((v) => !v.includes('\0'))
    .optional(),
})
export type BoardQuery = z.infer<typeof boardQuery>
const lane = z.strictObject({ id: z.string(), name: z.string() })
const boardCard = issue.extend({
  sprint_id: id.nullable().optional(),
  lane: lane.nullable(),
  remaining_seconds: z.int().nonnegative().nullable(),
  original_seconds: z.int().nonnegative().nullable(),
})
const column = pageOf(boardCard).extend({
  ...wip,
  wip_count: z.int().nonnegative(),
  wip_warning: z.boolean(),
  filtered_count: z.int().nonnegative(),
  id,
  name: z.string(),
  name_en: z.string(),
  count: z.int().nonnegative(),
  statuses: z.array(status),
})
const board = ref.extend({
  layout,
  estimate_unit: estimate,
  parallel_sprints: z.boolean(),
  quick_filters: z.array(z.strictObject({ id, name, query: query.optional() })),
  unmapped_statuses: z.array(status).optional(),
  available_statuses: z.array(status).optional(),
  favorite: z.boolean(),
  columns: z.array(column),
})
export type BoardView = z.infer<typeof board>
const sampleRef = {
  id: uid,
  version: 1,
  name: 'Витрина',
  kind: 'KANBAN',
  project_id: uid,
  home_project_id: uid,
  is_primary: false,
  filter_id: null,
}
const example = {
  ...sampleRef,
  layout: defaultLayout,
  quick_filters: [],
  estimate_unit: 'POINTS',
  parallel_sprints: false,
  favorite: false,
  columns: [
    {
      id: uid,
      name: 'К выполнению',
      name_en: 'To do',
      count: 1,
      wip_min: null,
      wip_max: null,
      include_subtasks: true,
      wip_count: 1,
      wip_warning: false,
      filtered_count: 1,
      statuses: [exampleIssue.status],
      data: [{ ...exampleIssue, lane: null, remaining_seconds: null, original_seconds: null }],
      has_more: false,
      next_cursor: null,
    },
  ],
}
export const rankInput = z.strictObject({
  issue_id: id,
  before_issue_id: id.nullable().optional(),
  in_backlog: z.boolean(),
})
export type RankInput = z.infer<typeof rankInput>
const position = z.strictObject({
  board_id: id,
  version,
  issue_id: id,
  before_issue_id: id.nullable(),
  in_backlog: z.boolean(),
})
const move = { issue_id: uid, in_backlog: false }
const input = {
  name: sampleRef.name,
  kind: sampleRef.kind,
  project_id: uid,
  columns: [
    { name: 'Очередь', status_ids: [uid] },
    { name: 'Готово', status_ids: ['00000000-0000-4000-8000-000000000002'] },
  ],
}
export const boardOperations: Operation[] = [
  {
    id: 'board.list',
    method: 'GET',
    path: tenant + '/projects/{id}/boards',
    query: pageQuery,
    scope: 'project',
    summary: 'Доски проекта с доступными источниками',
    response: pageOf(ref),
    examples: [
      { result: { data: [sampleRef], has_more: false, next_cursor: null } },
      errorCase(404, 'NOT_FOUND'),
    ],
  },
  {
    id: 'board.create',
    method: 'POST',
    path: tenant + '/boards',
    scope: 'project',
    summary: 'Создать доску проекта или сохранённого фильтра',
    status: 201,
    request: boardInput,
    response: ref,
    examples: [{ body: input, result: sampleRef }, errorCase(422, 'VALIDATION_ERROR')],
  },
  {
    id: 'board.configure',
    method: 'PUT',
    path: tenant + '/boards/{id}',
    scope: 'project',
    summary: 'Настроить колонки, карточки, ограничения и фильтры доски',
    match: true,
    request: boardInput,
    response: ref,
    examples: [{ body: input, result: { ...sampleRef, version: 2 } }, errorCase(412, 'STALE_VERSION')],
  },
  {
    id: 'board.statuses',
    method: 'GET',
    path: tenant + '/projects/{id}/board-statuses',
    scope: 'project',
    summary: 'Доступные статусы источника при настройке доски',
    query: z.strictObject({ filter_id: id.optional() }),
    response: z.strictObject({ statuses: z.array(status) }),
    examples: [{ result: { statuses: [exampleIssue.status] } }, errorCase(404, 'NOT_FOUND')],
  },
  {
    id: 'board.rank',
    method: 'PUT',
    path: tenant + '/boards/{id}/rank',
    scope: 'project',
    summary: 'Переставить карточку на доске без перехода и изменения приоритета',
    match: true,
    request: rankInput,
    response: position,
    examples: [
      { body: move, result: { ...move, board_id: uid, version: 2, before_issue_id: null } },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
  {
    id: 'board.get',
    scope: 'project',
    method: 'GET',
    path: tenant + '/boards/{id}',
    query: boardQuery,
    response: board,
    summary: 'Открыть доступные карточки по колонкам доски',
    examples: [{ query: { column_id: uid }, result: example }, errorCase(404, 'NOT_FOUND')],
  },
]
