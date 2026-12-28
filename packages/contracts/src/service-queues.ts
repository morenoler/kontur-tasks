import { z } from 'zod'
import {
  dateTime,
  errorCase,
  exampleId as uid,
  id,
  pageOf,
  pageQuery,
  tenant,
  type Operation,
  version,
} from './base.js'
import { dictionary, person, status } from './projects.js'
import { queueColumns, queueSorts, slaEvents, slaMetrics, slaStates } from './service-queue-options.js'
export type { QueueColumn, QueueSort, SlaMetric } from './service-queue-options.js'

const text = (max: number, min = 1) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((s) => !s.includes('\0'))
const code = z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/)
const minute = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const range = z.strictObject({ start: minute, end: z.union([minute, z.literal('24:00')]) })
const calendar = z.strictObject({
  code,
  name: text(120),
  time_zone: text(100),
  week: z
    .array(range.extend({ weekday: z.int().min(1).max(7) }))
    .min(1)
    .max(168),
  exceptions: z
    .array(
      z.strictObject({
        date: z.iso.date().refine((day) => !day.startsWith('0000-')),
        ranges: z.array(range).max(24),
      }),
    )
    .max(1000),
})
const metric = z.enum(slaMetrics)
const event = z.union([z.enum(slaEvents), z.strictObject({ status_id: id })])
const events = z.array(event).min(1).max(100)
const policy = z.strictObject({
  metric,
  priority: z.int().positive().max(2147483647),
  calendar: code,
  target_seconds: z.int().positive().max(2147483647),
  when: z.strictObject({
    priority_id: id.optional(),
    request_type_id: id.optional(),
    channel: z.enum(['PORTAL', 'EMAIL', 'CHAT', 'WIDGET']).optional(),
  }),
  start: events,
  pause_status_ids: z.array(id).max(100),
  finish: events,
})
const project = z.strictObject({ project_id: id })
const slaInput = project.extend({
  calendars: z.array(calendar).min(1).max(30),
  policies: z.array(policy).min(2).max(200),
})
const settings = slaInput.extend({ version })
const cycle = z.strictObject({
  id,
  metric,
  cycle_no: version,
  policy_version: version,
  calendar: code,
  started_at: dateTime,
  finished_at: dateTime.nullable(),
  due_at: dateTime.nullable(),
  breached_at: dateTime.nullable(),
  target_seconds: z.int().positive(),
  elapsed_seconds: z.int().nonnegative(),
  remaining_seconds: z.int(),
  state: z.enum(slaStates),
  breached: z.boolean(),
})
const history = z.strictObject({ request_id: id, cycles: z.array(cycle) })
const sla = z
  .strictObject({
    metric: metric.optional(),
    state: z.enum([...slaStates, 'BREACHED']).optional(),
    remaining_min: z.int().optional(),
    remaining_max: z.int().optional(),
  })
  .refine(
    (value) =>
      Object.keys(value).length > 0 &&
      (value.remaining_min === undefined ||
        value.remaining_max === undefined ||
        value.remaining_min <= value.remaining_max),
  )
const queueInput = project.extend({
  name: text(160),
  parent_id: id.nullable(),
  position: z.int().nonnegative().max(2147483647),
  jql: text(8192, 0),
  columns: z
    .array(z.enum(queueColumns))
    .min(1)
    .max(queueColumns.length)
    .refine((cols) => new Set(cols).size === cols.length),
  sla: sla.nullable(),
})
const queue = queueInput.extend({ id, version, is_default: z.boolean(), count: z.int().nonnegative() })
const queueQuery = pageQuery.extend({ project_id: id })
const list = pageOf(queue).extend({ can_manage: z.boolean() })
const requestQuery = pageQuery.extend({
  q: text(255, 0).optional(),
  sort: z.enum(queueSorts).optional(),
  direction: z.enum(['asc', 'desc']).optional(),
})
const request = z.strictObject({
  id,
  issue_id: id,
  key: z.string(),
  summary: z.string(),
  status,
  priority: dictionary,
  assignee: person.nullable(),
  channel: z.string(),
  created: dateTime,
  updated: dateTime,
  cycles: z.array(cycle),
})
const requests = pageOf(request).extend({ total: z.int().nonnegative() })
export type SlaCalendar = z.infer<typeof calendar>
export type SlaRange = z.infer<typeof range>
export type SlaPolicy = z.infer<typeof policy>
export type SlaEvent = z.infer<typeof event>
export type SlaInput = z.infer<typeof slaInput>
export type SlaSettings = z.infer<typeof settings>
export type SlaCycle = z.infer<typeof cycle>
export type SlaHistory = z.infer<typeof history>
export type QueueInput = z.infer<typeof queueInput>
export type ServiceQueue = z.infer<typeof queue>
export type QueueQuery = z.infer<typeof queueQuery>
export type QueueList = z.infer<typeof list>
export type QueueRequestQuery = z.infer<typeof requestQuery>
export type QueueRequest = z.infer<typeof request>
export type QueueRequests = z.infer<typeof requests>

const base = tenant + '/service',
  queues = base + '/queues',
  single = queues + '/{id}',
  configuration = base + '/sla'
const scope = 'project'
const input: QueueInput = {
  project_id: uid,
  name: 'Без исполнителя',
  parent_id: null,
  position: 0,
  jql: 'assignee IS EMPTY',
  columns: ['key', 'summary', 'RESOLUTION'],
  sla: null,
}
const sample: ServiceQueue = { ...input, id: uid, version: 1, is_default: false, count: 0 }
const goals: SlaInput = {
  project_id: uid,
  calendars: [
    {
      code: 'DAYS',
      name: 'Будние дни',
      time_zone: 'UTC',
      week: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start: '09:00', end: '17:00' })),
      exceptions: [],
    },
  ],
  policies: slaMetrics.map((metric) => ({
    metric,
    priority: 1,
    calendar: 'DAYS',
    target_seconds: 7200,
    when: {},
    start: metric === 'RESOLUTION' ? ['CREATED', 'REOPENED'] : ['CREATED'],
    pause_status_ids: [],
    finish: metric === 'RESOLUTION' ? ['DONE'] : ['AGENT_REPLIED'],
  })),
}
const missing = errorCase(404, 'NOT_FOUND'),
  denied = errorCase(403, 'FORBIDDEN'),
  stale = errorCase(412, 'STALE_VERSION')
const page = { has_more: false, next_cursor: null }
export const queueOperations: Operation[] = [
  {
    id: 'service.queues',
    method: 'GET',
    scope,
    path: queues,
    summary: 'Очереди проекта и число доступных обращений',
    query: queueQuery,
    response: list,
    examples: [{ query: { project_id: uid }, result: { ...page, data: [sample], can_manage: true } }, denied],
  },
  {
    id: 'service.createQueue',
    method: 'POST',
    scope,
    path: queues,
    summary: 'Добавить очередь обращений',
    request: queueInput,
    status: 201,
    response: queue,
    examples: [{ body: input, result: sample }, denied],
  },
  {
    id: 'service.updateQueue',
    method: 'PUT',
    scope,
    path: single,
    summary: 'Изменить состав, столбцы и положение очереди',
    match: true,
    request: queueInput,
    response: queue,
    examples: [{ body: input, result: { ...sample, version: 2 } }, stale],
  },
  {
    id: 'service.deleteQueue',
    method: 'DELETE',
    scope,
    path: single,
    summary: 'Удалить очередь без удаления обращений',
    match: true,
    status: 204,
    examples: [{ status: 204 }, stale],
  },
  {
    id: 'service.queueRequests',
    method: 'GET',
    scope,
    path: single + '/requests',
    summary: 'Обращения в очереди с текущими сроками',
    query: requestQuery,
    response: requests,
    examples: [{ query: { sort: 'sla' }, result: { ...page, data: [], total: 0 } }, missing],
  },
  {
    id: 'service.sla',
    method: 'GET',
    scope: 'issue',
    path: base + '/requests/{id}/sla',
    summary: 'История сроков обслуживания по обращению',
    response: history,
    examples: [{ result: { request_id: uid, cycles: [] } }, missing],
  },
  {
    id: 'service.slaSettings',
    method: 'GET',
    scope,
    path: configuration,
    summary: 'Календари и правила обслуживания проекта',
    query: project,
    response: settings,
    examples: [{ query: { project_id: uid }, result: { ...goals, version: 1 } }, denied],
  },
  {
    id: 'service.updateSla',
    method: 'PUT',
    scope,
    path: configuration,
    summary: 'Опубликовать редакцию календарей и правил обслуживания',
    match: true,
    request: slaInput,
    response: settings,
    examples: [{ body: goals, result: { ...goals, version: 2 } }, stale],
  },
]
