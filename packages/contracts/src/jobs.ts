import { z } from 'zod'
import {
  id,
  tenant,
  version,
  dateTime,
  exampleId as uid,
  pageQuery,
  pageOf,
  errorCase,
  type Operation,
} from './base.js'
export const accepted = z.strictObject({ job_id: id, status_url: z.string() })
export type Accepted = z.infer<typeof accepted>
const job = z.strictObject({
  id,
  version,
  kind: z.enum(['WORKFLOW', 'EXPORT']),
  state: z.enum(['QUEUED', 'RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED']),
  phase: z.enum(['PREPARE', 'SWITCH', 'FINISHED']),
  progress: z.int().min(0).max(100),
  error_count: z.int().nonnegative(),
  error_code: z.string().nullable(),
  created_at: dateTime,
  updated_at: dateTime,
  result_url: z.string().nullable(),
  result_expires_at: dateTime.nullable(),
})
export type Job = z.infer<typeof job>
const item: Job = {
  id: uid,
  version: 1,
  kind: 'WORKFLOW',
  state: 'QUEUED',
  phase: 'PREPARE',
  progress: 0,
  error_count: 0,
  error_code: null,
  created_at: '2026-03-01T12:00:00Z',
  updated_at: '2026-03-01T12:00:00Z',
  result_url: null,
  result_expires_at: null,
}
const base = tenant + '/jobs',
  path = base + '/{id}',
  empty = z.strictObject({})
export const jobOperations: Operation[] = [
  {
    id: 'job.list',
    method: 'GET',
    path: base,
    scope: 'organization',
    query: pageQuery,
    summary: 'Получить свои фоновые задания',
    response: pageOf(job),
    examples: [
      { result: { data: [item], next_cursor: null, has_more: false } },
      errorCase(409, 'CURSOR_INVALID'),
    ],
  },
  {
    id: 'job.get',
    method: 'GET',
    path,
    scope: 'organization',
    summary: 'Проверить состояние и доступность результата задания',
    response: job,
    examples: [{ result: item }, errorCase(404, 'NOT_FOUND')],
  },
  {
    id: 'job.cancel',
    method: 'POST',
    path: path + '/cancel',
    scope: 'organization',
    summary: 'Отменить задание до следующей порции данных',
    request: empty,
    response: job,
    match: true,
    examples: [
      { body: {}, result: { ...item, state: 'CANCELLED', phase: 'FINISHED', version: 2 } },
      errorCase(409, 'CONFLICT'),
    ],
  },
  {
    id: 'job.retry',
    method: 'POST',
    path: path + '/retry',
    scope: 'organization',
    summary: 'Возобновить задание после сбоя с последней сохранённой позиции',
    request: empty,
    response: job,
    match: true,
    examples: [{ body: {}, result: { ...item, version: 4 } }, errorCase(412, 'STALE_VERSION')],
  },
]
