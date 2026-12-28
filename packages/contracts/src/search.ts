import { z } from 'zod'
import {
  id,
  version,
  tenant,
  exampleId as uid,
  dateTime,
  pageOf,
  pageQuery,
  errorCase,
  type Operation,
} from './base.js'
import { type, person, status, dictionary } from './projects.js'
import { timezone } from './identity.js'
import { issueRef } from './issues.js'
const jql = z
  .string()
  .min(1)
  .refine((s) => [...s].length <= 8192 && !s.includes('\0'))
const fields = z
  .array(
    z.enum([
      'key',
      'id',
      'project',
      'issue',
      'summary',
      'type',
      'status',
      'statusCategory',
      'assignee',
      'reporter',
      'priority',
      'resolution',
      'parent',
      'due',
      'created',
      'updated',
      'sprint',
      'fixVersion',
      'component',
      'labels',
      'points',
    ]),
  )
  .max(21)
export const search = z.strictObject({
  jql,
  fields,
  cursor: z.string().min(1).max(4096).optional(),
  limit: z.int().min(1).max(100).optional(),
})
const row = z.strictObject({
  id,
  key: z.string(),
  version,
  project: z.string().optional(),
  issue: z.string().optional(),
  summary: z.string().optional(),
  type: type.optional(),
  status: status.optional(),
  statusCategory: z.enum(['TODO', 'IN_PROGRESS', 'DONE']).optional(),
  assignee: person.nullable().optional(),
  reporter: person.optional(),
  priority: dictionary.optional(),
  resolution: dictionary.nullable().optional(),
  parent: issueRef.nullable().optional(),
  due: z.iso.date().nullable().optional(),
  created: dateTime.optional(),
  updated: dateTime.optional(),
  points: z.number().nullable().optional(),
  sprint: z.array(z.string()).optional(),
  fixVersion: z.array(z.string()).optional(),
  component: z.array(z.string()).optional(),
  labels: z.array(z.string()).optional(),
})
export const newFilter = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .refine((v) => [...v].length <= 160),
  jql,
  columns: fields.min(1),
})
const filter = newFilter.extend({
  id,
  version,
  owner_id: id,
  role: z.enum(['OWNER', 'VIEW', 'EDIT']),
  favorite: z.boolean(),
})
const grant = z.strictObject({ subject_id: id, role: z.enum(['VIEW', 'EDIT']) })
export const filterGrants = z.strictObject({
  grants: z
    .array(grant)
    .max(500)
    .refine((xs) => new Set(xs.map((x) => x.subject_id)).size === xs.length),
})
export type FilterGrant = z.infer<typeof grant>
const schedule = z.strictObject({
  weekdays: z
    .array(z.int().min(1).max(7))
    .min(1)
    .max(7)
    .refine((days) => new Set(days).size === days.length),
  time: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/),
})
export const subscriptionInput = z.strictObject({
  recipient_id: id,
  schedule,
  timezone,
  send_empty: z.boolean(),
})
export type SubscriptionInput = z.infer<typeof subscriptionInput>
const subscription = subscriptionInput.extend({ id, version, filter_id: id, next_at: dateTime })
export type Subscription = z.infer<typeof subscription>
const digest = z.strictObject({
  id,
  filter_id: id,
  filter_name: z.string(),
  scheduled_at: dateTime,
  timezone,
})
const digestDetails = digest.extend({ issues: z.array(issueRef).max(200) })
export type FilterDigest = z.infer<typeof digest>
export type DigestDetails = z.infer<typeof digestDetails>
const path = tenant + '/filters'
const item = path + '/{id}'
const scope = 'organization'
const query = 'project = SHOP AND statusCategory != Done ORDER BY due ASC'
const cols = ['key', 'summary', 'due', 'assignee']
const values = { name: 'Магазин в работе', jql: query, columns: cols }
const example = { ...values, id: uid, version: 1, owner_id: uid, role: 'OWNER', favorite: false }
const page = (...data: unknown[]) => ({ data, has_more: false, next_cursor: null })
const grantExample = { subject_id: '352ad4d7-ac78-4443-baca-cb02f30bcab0', role: 'VIEW' }
const scheduleExample = {
  recipient_id: uid,
  schedule: { weekdays: [1, 2, 3, 4, 5], time: '09:30' },
  timezone: 'Europe/Moscow',
  send_empty: false,
}
const entry = { ...scheduleExample, id: uid, version: 1, filter_id: uid, next_at: '2027-01-11T06:30:00Z' }
const inbox = {
  id: uid,
  filter_id: uid,
  filter_name: values.name,
  scheduled_at: entry.next_at,
  timezone: entry.timezone,
}
const missing = errorCase(404, 'NOT_FOUND')
export const searchOperations: Operation[] = [
  {
    id: 'search.issues',
    scope,
    method: 'POST',
    path: tenant + '/search',
    read: true,
    summary: 'Найти доступные задачи по JQL',
    request: search,
    response: pageOf(row),
    examples: [
      {
        body: { jql: query, fields: cols, limit: 50 },
        result: page({
          id: uid,
          key: 'SHOP-42',
          summary: 'Чек приходит дважды',
          version: 5,
          due: '2027-01-15',
          assignee: { id: uid, name: 'Иван' },
        }),
      },
      errorCase(422, 'VALIDATION_ERROR'),
    ],
  },
  {
    id: 'filter.list',
    scope,
    method: 'GET',
    path,
    query: pageQuery,
    response: pageOf(filter),
    summary: 'Доступные сохранённые фильтры',
    examples: [{ result: page(example) }, { result: page() }],
  },
  {
    id: 'filter.get',
    scope,
    method: 'GET',
    path: item,
    response: filter,
    summary: 'Прочитать доступный фильтр',
    examples: [{ result: example }, missing],
  },
  {
    id: 'filter.create',
    scope,
    method: 'POST',
    path,
    status: 201,
    request: newFilter,
    response: filter,
    summary: 'Сохранить личный запрос и выбор столбцов',
    examples: [{ body: values, result: example }, errorCase(422, 'VALIDATION_ERROR')],
  },
  {
    id: 'filter.edit',
    scope,
    method: 'PATCH',
    path: item,
    match: true,
    request: newFilter.partial().refine((v) => Object.keys(v).length > 0),
    response: filter,
    summary: 'Обновить фильтр',
    examples: [
      {
        body: { name: 'Обновлённый список' },
        result: { ...example, version: 2, name: 'Обновлённый список' },
      },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
  {
    id: 'filter.grants',
    scope,
    method: 'GET',
    path: item + '/grants',
    query: pageQuery,
    response: pageOf(grant),
    summary: 'Показать владельцу доступ к фильтру',
    examples: [{ result: page(grantExample) }, missing],
  },
  {
    id: 'filter.share',
    scope,
    method: 'PUT',
    path: item + '/grants',
    match: true,
    request: filterGrants,
    response: filter,
    summary: 'Заменить права на фильтр',
    examples: [
      { body: { grants: [grantExample] }, result: { ...example, version: 2 } },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
  {
    id: 'filter.subscriptions',
    scope,
    method: 'GET',
    path: item + '/subscriptions',
    query: pageQuery,
    response: pageOf(subscription),
    summary: 'Расписания дайджестов фильтра',
    examples: [{ result: page(entry) }, missing],
  },
  {
    id: 'filter.subscribe',
    scope,
    method: 'POST',
    path: item + '/subscriptions',
    request: subscriptionInput,
    response: subscription,
    status: 201,
    summary: 'Подписаться на выборку по дням недели и местному времени',
    examples: [{ body: scheduleExample, result: entry }, errorCase(422, 'VALIDATION_ERROR')],
  },
  {
    id: 'filter.unsubscribe',
    scope,
    method: 'DELETE',
    path: tenant + '/subscriptions/{id}',
    match: true,
    status: 204,
    summary: 'Остановить подписку и удалить её дайджесты',
    examples: [{}, missing],
  },
  {
    id: 'digest.list',
    scope,
    method: 'GET',
    path: tenant + '/filter-digests',
    query: pageQuery,
    response: pageOf(digest),
    summary: 'Дайджесты текущего получателя',
    examples: [{ result: page(inbox) }, { result: page() }],
  },
  {
    id: 'digest.get',
    scope,
    method: 'GET',
    path: tenant + '/filter-digests/{id}',
    response: digestDetails,
    summary: 'Первые 200 задач с повторной проверкой прав',
    examples: [
      { result: { ...inbox, issues: [{ id: uid, key: 'SHOP-42', summary: 'Чек приходит дважды' }] } },
      missing,
    ],
  },
  {
    id: 'filter.delete',
    scope,
    method: 'DELETE',
    path: item,
    match: true,
    status: 204,
    summary: 'Удалить свободный личный фильтр',
    examples: [{}, errorCase(409, 'CONFLICT')],
  },
]
