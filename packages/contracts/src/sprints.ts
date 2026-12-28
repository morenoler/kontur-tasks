import { z } from 'zod'
import {
  dateTime,
  id,
  version,
  tenant,
  exampleId as uid,
  pageQuery,
  pageOf,
  errorCase,
  type Operation,
} from './base.js'
import { issue, issueRef } from './issues.js'

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !v.includes('\0'))
const name = text(120).min(1)
const goal = text(4000)
const state = z.enum(['PLANNED', 'ACTIVE', 'CLOSED'])
const unit = z.enum(['POINTS', 'SECONDS', 'COUNT'])
const plan = z.strictObject({
  name,
  goal: goal.default(''),
  starts_at: dateTime.nullable().default(null),
  ends_at: dateTime.nullable().default(null),
})
const create = plan.extend({ board_id: id })
const edit = z
  .strictObject({
    name: name.optional(),
    goal: goal.optional(),
    starts_at: dateTime.nullable().optional(),
    ends_at: dateTime.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0)
const dates = z.strictObject({ starts_at: dateTime, ends_at: dateTime })
const ref = plan.extend({
  id,
  version,
  board_id: id,
  state,
  started_at: dateTime.nullable(),
  closed_at: dateTime.nullable(),
  estimate_unit: unit,
})
const count = z.int().nonnegative()
const volume = z.strictObject({
  count,
  estimate: z.number().nonnegative(),
  unestimated: count,
  done: count,
  done_estimate: z.number().nonnegative(),
  remaining_seconds: count,
  flagged: count,
})
const sprint = ref.extend({ volume })
const member = issue.extend({
  estimate: z.number().nullable(),
  done: z.boolean(),
  original_seconds: count.nullable(),
  remaining_seconds: count.nullable(),
})
const detail = sprint.extend(pageOf(member).shape)
const listing = pageQuery.extend({ state: state.optional() })
const change = z.strictObject({
  add_ids: z.array(id).max(500).default([]),
  remove_ids: z.array(id).max(500).default([]),
  from_sprint_id: id.optional(),
  from_version: version.optional(),
})
const changed = z.strictObject({ sprint, source: sprint.nullable() })
const token = z.string().min(1).max(255)
const preview = z.strictObject({
  sprint,
  done: z.array(issueRef),
  remaining: z.array(issueRef),
  blockers: z.array(issueRef),
  preview_token: token,
})
const destination = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('BACKLOG') }),
  z.strictObject({ kind: z.literal('PLANNED'), id, version }),
  plan.extend({ kind: z.literal('NEW') }),
])
const complete = z.strictObject({ preview_token: token, destination })
const result = z.strictObject({ sprint, destination: ref.nullable() })

export type SprintPlan = z.infer<typeof plan>
export type SprintCreate = z.infer<typeof create>
export type SprintEdit = z.infer<typeof edit>
export type SprintDates = z.infer<typeof dates>
export type SprintQuery = z.infer<typeof listing>
export type SprintMembers = z.infer<typeof change>
export type SprintComplete = z.infer<typeof complete>
export type SprintResult = z.infer<typeof result>
export type SprintRef = z.infer<typeof ref>
export type SprintSummary = z.infer<typeof sprint>
export type SprintPreview = z.infer<typeof preview>
export type SprintDetail = z.infer<typeof detail>
export type SprintVolume = z.infer<typeof volume>

const sample = {
  board_id: uid,
  name: 'Сборка 1',
  goal: 'Выпустить обновление',
  starts_at: '2027-02-01T09:00:00Z',
  ends_at: '2027-02-15T09:00:00Z',
}
const base = {
  ...sample,
  id: uid,
  version: 1,
  state: 'PLANNED',
  started_at: null,
  closed_at: null,
  estimate_unit: 'POINTS',
}
const planned = {
  ...base,
  volume: {
    count: 1,
    estimate: 3,
    unestimated: 0,
    done: 0,
    done_estimate: 0,
    remaining_seconds: 0,
    flagged: 0,
  },
}
const active = { ...planned, version: 3, state: 'ACTIVE', started_at: sample.starts_at }
const page = { has_more: false, next_cursor: null }
const stale = errorCase(412, 'STALE_VERSION')
const missing = errorCase(404, 'NOT_FOUND')
const conflict = errorCase(409, 'CONFLICT')
const url = tenant + '/sprints/{id}'
export const sprintOperations: Operation[] = [
  {
    id: 'sprint.list',
    scope: 'project',
    method: 'GET',
    path: tenant + '/boards/{id}/sprints',
    summary: 'Спринты доски с доступным объёмом работ',
    query: listing,
    response: pageOf(sprint),
    examples: [{ result: { ...page, data: [planned] } }, missing],
  },
  {
    id: 'sprint.create',
    scope: 'project',
    method: 'POST',
    path: tenant + '/sprints',
    status: 201,
    summary: 'Запланировать спринт',
    request: create,
    response: ref,
    examples: [{ body: sample, result: base }, errorCase(422, 'VALIDATION_ERROR')],
  },
  {
    id: 'sprint.edit',
    scope: 'project',
    method: 'PATCH',
    path: url,
    match: true,
    summary: 'Изменить параметры спринта',
    request: edit,
    response: ref,
    examples: [{ body: { goal: 'Обновить' }, result: { ...base, version: 2, goal: 'Обновить' } }, stale],
  },
  {
    id: 'sprint.get',
    scope: 'project',
    method: 'GET',
    path: url,
    summary: 'Состав и оценки спринта',
    query: pageQuery,
    response: detail,
    examples: [{ result: { ...planned, ...page, data: [] } }, missing],
  },
  {
    id: 'sprint.members',
    scope: 'project',
    method: 'PUT',
    path: url + '/members',
    match: true,
    summary: 'Изменить состав или перенести задачи между спринтами',
    request: change,
    response: changed,
    examples: [
      {
        body: { add_ids: [uid], remove_ids: [] },
        result: { sprint: { ...planned, version: 2 }, source: null },
      },
      stale,
    ],
  },
  {
    id: 'sprint.start',
    scope: 'project',
    method: 'POST',
    path: url + '/start',
    match: true,
    summary: 'Начать спринт и зафиксировать исходный объём',
    request: dates,
    response: sprint,
    examples: [{ body: { starts_at: sample.starts_at, ends_at: sample.ends_at }, result: active }, conflict],
  },
  {
    id: 'sprint.completion',
    scope: 'project',
    method: 'GET',
    path: url + '/completion',
    summary: 'Проверить готовность спринта к завершению',
    response: preview,
    examples: [
      {
        result: {
          sprint: active,
          done: [],
          remaining: [{ id: uid, key: 'SHOP-42', summary: 'Обновление' }],
          blockers: [],
          preview_token: 'sample',
        },
      },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  {
    id: 'sprint.complete',
    scope: 'project',
    method: 'POST',
    path: url + '/complete',
    match: true,
    summary: 'Завершить спринт и перенести остаток',
    request: complete,
    response: result,
    examples: [
      {
        body: { preview_token: 'sample', destination: { kind: 'BACKLOG' } },
        result: {
          sprint: { ...active, state: 'CLOSED', closed_at: sample.ends_at, version: 4 },
          destination: null,
        },
      },
      conflict,
    ],
  },
]
