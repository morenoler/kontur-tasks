import { z } from 'zod'
import {
  id,
  version,
  tenant,
  dateTime,
  pageOf,
  pageQuery,
  exampleId as uid,
  errorCase,
  type Operation,
} from './base.js'
import { person } from './projects.js'

const remaining_mode = z.enum(['KEEP', 'AUTO', 'SET'])
const remaining_seconds = z.int().nonnegative()
const mode = { remaining_mode, remaining_seconds: remaining_seconds.optional() }
const seconds = z.int().positive()
const started_at = dateTime.refine(
  (v) =>
    Number.isFinite(Date.parse(v)) &&
    new Date(v).getUTCFullYear() >= 1 &&
    new Date(v).getUTCFullYear() <= 9999,
)
const note = z
  .string()
  .trim()
  .refine((s) => !s.includes('\0') && [...s].length <= 30000)
  .nullable()
  .optional()
function consistent(input: { remaining_mode: string; remaining_seconds?: number | string }) {
  return (input.remaining_mode === 'SET') === (input.remaining_seconds !== undefined)
}
const invalid = { path: ['remaining_seconds'] }
export const newWorklog = z.strictObject({ started_at, seconds, note, ...mode }).refine(consistent, invalid)
export const changeWorklog = z
  .strictObject({ started_at: started_at.optional(), seconds: seconds.optional(), note, ...mode })
  .refine(consistent, invalid)
  .refine((v) => v.started_at !== undefined || v.seconds !== undefined || v.note !== undefined)
export const removeWorklog = z
  .strictObject({
    remaining_mode,
    remaining_seconds: z
      .string()
      .regex(/^\d{1,16}$/)
      .refine((s) => Number.isSafeInteger(Number(s)))
      .optional(),
  })
  .refine(consistent, invalid)
export type NewWorklog = z.infer<typeof newWorklog>
export type ChangeWorklog = z.infer<typeof changeWorklog>
export type RemoveWorklog = z.infer<typeof removeWorklog>
const log = z.strictObject({
  id,
  issue_id: id,
  author: person,
  started_at: dateTime,
  seconds,
  note: z.string().nullable(),
  version,
  created_at: dateTime,
  updated_at: dateTime,
  can_edit: z.boolean(),
})
export type Worklog = z.infer<typeof log>
const totals = {
  issue_version: version,
  spent_seconds: z.int().nonnegative(),
  remaining_seconds: remaining_seconds.nullable(),
}
const result = log.extend(totals)
const removed = z.strictObject({ id, version, deleted_at: dateTime, ...totals })
const path = tenant + '/worklogs/{id}',
  list = tenant + '/issues/{id}/worklogs',
  scope = 'issue'
const at = '2026-12-27T12:00:00.000Z'
const entry = {
  id: uid,
  issue_id: uid,
  author: { id: uid, name: 'Анна' },
  started_at: at,
  seconds: 10800,
  note: null,
  version: 1,
  created_at: at,
  updated_at: at,
  can_edit: true,
}
const created = { ...entry, issue_version: 2, spent_seconds: 10800, remaining_seconds: 18000 }
export const worklogOperations: Operation[] = [
  {
    id: 'worklog.list',
    scope,
    path: list,
    method: 'GET',
    query: pageQuery,
    response: pageOf(log),
    summary: 'Журнал работы по задаче',
    examples: [
      { result: { data: [entry], has_more: false, next_cursor: null } },
      errorCase(404, 'NOT_FOUND'),
    ],
  },
  {
    id: 'worklog.create',
    scope,
    path: list,
    method: 'POST',
    match: true,
    status: 201,
    request: newWorklog,
    response: result,
    summary: 'Учесть время с проверкой версии задачи',
    examples: [
      { body: { started_at: at, seconds: 10800, remaining_mode: 'AUTO' }, result: created },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
  {
    id: 'worklog.edit',
    scope,
    path,
    method: 'PATCH',
    match: true,
    request: changeWorklog,
    response: result,
    summary: 'Исправить запись и пересчитать остаток',
    examples: [
      {
        body: { seconds: 7200, remaining_mode: 'AUTO' },
        result: {
          ...created,
          version: 2,
          seconds: 7200,
          issue_version: 3,
          spent_seconds: 7200,
          remaining_seconds: 21600,
        },
      },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  {
    id: 'worklog.remove',
    scope,
    path,
    method: 'DELETE',
    match: true,
    query: removeWorklog,
    response: removed,
    summary: 'Исключить запись из затрат и вернуть новые итоги',
    examples: [
      {
        query: { remaining_mode: 'KEEP' },
        result: {
          id: uid,
          version: 3,
          issue_version: 4,
          deleted_at: at,
          spent_seconds: 0,
          remaining_seconds: 21600,
        },
      },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
]
