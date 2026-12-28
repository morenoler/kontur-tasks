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
const filter = newFilter.extend({ id, version, owner_id: id, favorite: z.boolean() })
const path = tenant + '/filters'
const item = path + '/{id}'
const scope = 'organization'
const query = 'project = SHOP AND statusCategory != Done ORDER BY due ASC'
const cols = ['key', 'summary', 'due', 'assignee']
const values = { name: 'Магазин в работе', jql: query, columns: cols }
const example = { ...values, id: uid, version: 1, owner_id: uid, favorite: false }
const page = (...data: unknown[]) => ({ data, has_more: false, next_cursor: null })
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
    summary: 'Мои сохранённые фильтры',
    examples: [{ result: page(example) }, { result: page() }],
  },
  {
    id: 'filter.get',
    scope,
    method: 'GET',
    path: item,
    response: filter,
    summary: 'Прочитать личный фильтр',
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
