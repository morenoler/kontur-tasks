import { z } from 'zod'
import {
  id,
  version,
  dateTime,
  pageOf,
  pageQuery,
  errorCase,
  exampleId as uid,
  tenant,
  type Operation,
} from './base.js'
import { timezone } from './identity.js'
import { accepted } from './jobs.js'
import { projectRole } from './projects.js'

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !v.includes('\0'))
const jql = text(5000)
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const unique = (values: unknown[]) => new Set(values).size === values.length
const ruleScope = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('PROJECT'), project_id: id }),
  z.strictObject({ kind: z.literal('PROJECT_SET'), project_ids: z.array(id).min(2).max(100).refine(unique) }),
  z.strictObject({ kind: z.literal('TENANT') }),
])
const event = z.enum([
  'issue.created',
  'issue.updated',
  'issue.transitioned',
  'comment.created',
  'release.published',
  'delivery.received',
  'webhook.received',
  'manual',
])
const trigger = z.union([
  z.strictObject({ event }),
  z.strictObject({
    event: z.literal('schedule'),
    time: clock,
    time_zone: timezone,
    days: z.array(z.int().min(1).max(7)).min(1).max(7).refine(unique),
    jql,
  }),
])
const target = z.enum(['PARENT', 'CHILDREN', 'LINKS'])
const field = text(80)
const value = z
  .union([
    z
      .string()
      .max(30000)
      .refine((v) => !v.includes('\0')),
    z.boolean(),
    z.number(),
  ])
  .nullable()
const predicate = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('jql'), jql }),
  z.strictObject({ kind: z.literal('related'), target, jql }),
  z.strictObject({
    kind: z.literal('role'),
    role: projectRole,
    subject: z.enum(['ASSIGNEE', 'ACTOR', 'REPORTER']),
  }),
  z.strictObject({
    kind: z.literal('field'),
    field,
    operator: z.enum(['EQ', 'NE', 'LT', 'GT', 'EMPTY', 'NOT_EMPTY']),
    value: value.optional(),
  }),
])
export type RulePredicate = z.infer<typeof predicate>
export type RuleCondition = RulePredicate | { kind: 'and' | 'or' | 'not'; items: RuleCondition[] }

// Build a finite schema so malformed nested expressions never recurse beyond
// the evaluator's depth budget. This also keeps inline OpenAPI schemas portable.
function condition(depth: number): z.ZodType<RuleCondition> {
  if (depth === 0) return predicate
  return z.union([
    predicate,
    z
      .strictObject({
        kind: z.enum(['and', 'or', 'not']),
        items: z
          .array(condition(depth - 1))
          .min(1)
          .max(50),
      })
      .refine((c) => c.kind !== 'not' || c.items.length === 1),
  ])
}

const ref = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const edge = ref.nullable()
const step = { id: ref, next: edge }
const branch = { kind: z.literal('condition'), id: ref, yes: edge, no: edge }
const transition = { ...step, kind: z.literal('transition'), resolution_id: id.optional() }
const node = z.union([
  z.strictObject({ ...branch, jql }),
  z.strictObject({ ...branch, condition: condition(5) }),
  z.strictObject({ ...step, kind: z.literal('branch'), target, start: ref }),
  z.strictObject({ ...step, kind: z.literal('assign'), user_id: id.nullable() }),
  z.strictObject({
    ...step,
    kind: z.literal('comment'),
    body: text(30000),
    visibility: z.enum(['SHARED', 'INTERNAL']),
  }),
  z.strictObject({ ...step, kind: z.literal('notify'), body: text(2000), user_id: id.optional() }),
  z.strictObject({
    ...step,
    kind: z.literal('create'),
    summary: text(255),
    type_id: id,
    project_id: id.optional(),
  }),
  z.strictObject({ ...step, kind: z.literal('edit'), field, value }),
  z.strictObject({ ...transition, transition_id: id }),
  z.strictObject({ ...transition, transition_code: text(80) }),
  z.strictObject({ ...step, kind: z.literal('http'), connection_id: id, body: text(30000) }),
])
export type RuleNode = z.infer<typeof node>
export type RuleTarget = z.infer<typeof target>
export type RuleTrigger = z.infer<typeof trigger>
export type RuleScope = z.infer<typeof ruleScope>
export const ruleDraft = z.strictObject({
  name: text(150),
  scope: ruleScope,
  trigger,
  nodes: z.array(node).min(1).max(50),
  actor_id: id.nullable().optional(),
  scope_confirmed: z.boolean().optional(),
  allow_chaining: z.boolean().optional(),
})
export type RuleDraft = z.infer<typeof ruleDraft>
const rulePatch = ruleDraft.partial().refine((v) => Object.keys(v).length > 0)
const detail = ruleDraft.extend({
  id,
  owner_id: id,
  actor_id: id,
  service_actor: z.boolean(),
  allow_chaining: z.boolean(),
  state: z.enum(['DRAFT', 'ENABLED', 'DISABLED']),
  version,
  revision: version,
})
export type RuleDetail = z.infer<typeof detail>
const ruleStep = z.strictObject({
  node_id: ref,
  issue_id: id.nullable(),
  kind: z.string(),
  state: z.enum(['SUCCEEDED', 'SKIPPED', 'FAILED', 'UNKNOWN', 'WAITING']),
  detail: z.string(),
})
export type RuleStep = z.infer<typeof ruleStep>
const run = z.strictObject({
  id,
  rule_id: id,
  revision: version,
  version,
  actions: z.int().nonnegative(),
  state: z.enum(['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'LIMIT_EXCEEDED', 'STOPPED', 'UNKNOWN']),
  issue_id: id.nullable(),
  error_code: z.string().nullable(),
  started_at: dateTime,
  finished_at: dateTime.nullable(),
  scheduled_at: dateTime.nullable(),
  missed_from: dateTime.nullable(),
  steps: z.array(ruleStep),
})
export type RuleRun = z.infer<typeof run>
const day = z.iso.date().refine((d) => !d.startsWith('0000-'))
const recurrence = z.strictObject({
  anchor_date: day,
  time: clock,
  time_zone: timezone,
  frequency: z.enum(['DAY', 'WEEK', 'MONTH']),
  interval: z.int().min(1).max(365),
  mode: z.enum(['CALENDAR', 'COMPLETION']),
  end_date: day.nullable(),
  shift_dates: z.boolean(),
  include_children: z.boolean(),
  paused: z.boolean(),
})
export const recurrenceInput = recurrence.refine((v) => !v.end_date || v.end_date >= v.anchor_date)
export type RecurrenceInput = z.infer<typeof recurrenceInput>
const recurrenceDetail = recurrence.extend({ issue_id: id, next_at: dateTime.nullable(), version })
export type Recurrence = z.infer<typeof recurrenceDetail>
const list = tenant + '/rules',
  path = list + '/{id}',
  runs = tenant + '/runs/{id}',
  repeat = tenant + '/issues/{id}/recurrence'
const empty = z.strictObject({})
const issue = z.strictObject({ issue_id: id })
const draft: RuleDraft = {
  name: 'Напомнить об оплате',
  scope: { kind: 'PROJECT', project_id: uid },
  trigger: { event: 'manual' },
  nodes: [{ kind: 'comment', id: 'a', next: null, visibility: 'SHARED', body: 'Проверьте {{issue.key}}' }],
}
const sample: RuleDetail = {
  ...draft,
  id: uid,
  owner_id: uid,
  actor_id: uid,
  service_actor: true,
  allow_chaining: false,
  state: 'DRAFT',
  revision: 1,
  version: 1,
}
const queued: RuleRun = {
  id: uid,
  rule_id: uid,
  issue_id: uid,
  revision: 1,
  version: 1,
  actions: 0,
  steps: [],
  state: 'QUEUED',
  error_code: null,
  started_at: '2027-01-30T06:00:00Z',
  finished_at: null,
  scheduled_at: null,
  missed_from: null,
}
const handle = { job_id: uid, status_url: '/api/v1/tenants/' + uid + '/runs/' + uid }
const schedule: RecurrenceInput = {
  anchor_date: '2027-01-31',
  time: '09:00',
  time_zone: 'Europe/Moscow',
  frequency: 'MONTH',
  interval: 1,
  mode: 'CALENDAR',
  end_date: null,
  paused: false,
  shift_dates: true,
  include_children: true,
}
const scheduled: Recurrence = { ...schedule, issue_id: uid, next_at: '2027-02-28T06:00:00Z', version: 2 }
const missing = errorCase(404, 'NOT_FOUND'),
  forbidden = errorCase(403, 'FORBIDDEN'),
  stale = errorCase(412, 'STALE_VERSION')
const page = (item: unknown) => ({ data: [item], has_more: false, next_cursor: null })
export const ruleOperations: Operation[] = [
  {
    id: 'rule.list',
    method: 'GET',
    path: list,
    scope: 'project',
    summary: 'Правила автоматизации выбранного проекта',
    query: pageQuery.extend({ project_id: id }),
    response: pageOf(detail),
    examples: [{ query: { project_id: uid }, result: page(sample) }, forbidden],
  },
  {
    id: 'rule.create',
    method: 'POST',
    path: list,
    scope: 'project',
    summary: 'Создать черновик правила с проверкой графа',
    request: ruleDraft,
    response: detail,
    status: 201,
    examples: [{ body: draft, result: sample }, errorCase(422, 'VALIDATION_ERROR')],
  },
  {
    id: 'rule.get',
    method: 'GET',
    path,
    scope: 'project',
    summary: 'Получить текущую редакцию правила',
    response: detail,
    examples: [{ result: sample }, missing],
  },
  {
    id: 'rule.update',
    method: 'PATCH',
    path,
    scope: 'project',
    summary: 'Подготовить новую редакцию правила',
    match: true,
    request: rulePatch,
    response: detail,
    examples: [
      {
        body: { name: 'Проверить оплату' },
        result: { ...sample, name: 'Проверить оплату', revision: 2, version: 2 },
      },
      stale,
    ],
  },
  {
    id: 'rule.publish',
    method: 'POST',
    path: path + '/publish',
    scope: 'project',
    summary: 'Опубликовать редакцию и включить правило',
    match: true,
    request: empty,
    response: detail,
    examples: [{ body: {}, result: { ...sample, state: 'ENABLED', version: 2 } }, stale],
  },
  {
    id: 'rule.disable',
    method: 'POST',
    path: path + '/disable',
    scope: 'project',
    summary: 'Остановить новые запуски правила',
    match: true,
    request: empty,
    response: detail,
    examples: [{ body: {}, result: { ...sample, state: 'DISABLED', version: 3 } }, forbidden],
  },
  {
    id: 'rule.simulate',
    method: 'POST',
    path: path + '/simulate',
    scope: 'project',
    summary: 'Проверить шаги правила на выбранной задаче без сохранения изменений',
    read: true,
    request: issue,
    response: z.strictObject({ steps: z.array(ruleStep) }),
    examples: [
      {
        body: { issue_id: uid },
        result: {
          steps: [
            { node_id: 'a', issue_id: uid, kind: 'comment', state: 'SUCCEEDED', detail: 'ADD_COMMENT' },
          ],
        },
      },
      missing,
    ],
  },
  {
    id: 'rule.start',
    method: 'POST',
    path: path + '/runs',
    scope: 'project',
    summary: 'Поставить ручной запуск в очередь',
    request: issue,
    response: accepted,
    status: 202,
    examples: [{ body: { issue_id: uid }, result: handle }, forbidden],
  },
  {
    id: 'rule.runs',
    method: 'GET',
    path: path + '/runs',
    scope: 'project',
    summary: 'Просмотреть журнал запусков правила',
    query: pageQuery,
    response: pageOf(run),
    examples: [{ result: page(queued) }, missing],
  },
  {
    id: 'rule.run',
    method: 'GET',
    path: runs,
    scope: 'project',
    summary: 'Проверить состояние запуска и результаты шагов',
    response: run,
    examples: [{ result: queued }, missing],
  },
  {
    id: 'rule.retry',
    method: 'POST',
    path: runs + '/retry',
    scope: 'project',
    summary: 'Возобновить запуск с первого неподтверждённого шага',
    match: true,
    request: empty,
    response: accepted,
    status: 202,
    examples: [{ body: {}, result: handle }, errorCase(409, 'CONFLICT')],
  },
  {
    id: 'recurrence.get',
    method: 'GET',
    path: repeat,
    scope: 'issue',
    summary: 'Получить параметры повторения задачи и следующее время создания',
    response: z.strictObject({ recurrence: recurrenceDetail.nullable() }),
    examples: [{ result: { recurrence: scheduled } }, { result: { recurrence: null } }],
  },
  {
    id: 'recurrence.put',
    method: 'PUT',
    path: repeat,
    scope: 'issue',
    summary: 'Настроить или приостановить создание повторов задачи',
    match: true,
    request: recurrenceInput,
    response: recurrenceDetail,
    examples: [{ body: schedule, result: scheduled }, stale],
  },
  {
    id: 'recurrence.delete',
    method: 'DELETE',
    path: repeat,
    scope: 'issue',
    summary: 'Отменить будущие повторы задачи',
    match: true,
    status: 204,
    examples: [{}, missing],
  },
]
