import { z } from 'zod'
export type Verb = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export type Scope =
  | 'public'
  | 'metrics'
  | 'identity'
  | 'optional_identity'
  | 'organization'
  | 'administrator'
  | 'project'
  | 'issue'
  | 'portal'
export interface Example {
  body?: unknown
  query?: Record<string, unknown>
  result?: unknown
  status?: number
}
export interface Operation {
  id: string
  method: Verb
  path: string
  summary: string
  scope: Scope
  request?: z.ZodType
  query?: z.ZodObject
  response?: z.ZodType
  status?: number
  match?: boolean
  read?: boolean
  format?: 'text/plain' | 'text/event-stream' | 'application/octet-stream'
  examples: [Example, Example]
  errors?: number[]
}
export const id = z.uuid()
export const version = z.int().positive()
export const dateTime = z.iso.datetime({ offset: true })
export const pageQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().min(1).max(4096).optional(),
})
export const pageOf = <S extends z.ZodType>(item: S) =>
  z.strictObject({ data: z.array(item), next_cursor: z.string().nullable(), has_more: z.boolean() })
export const errorSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  trace_id: z.string(),
  errors: z
    .array(z.object({ field: z.string(), code: z.string(), message: z.string().optional() }))
    .optional(),
})
export const api = '/api/v1'
export const tenant = api + '/tenants/{tenant_id}'
export const exampleId = '00000000-0000-4000-8000-000000000001'
export const errorCase = (status: number, code: string): Example => ({
  status,
  result: { code, message: code, trace_id: exampleId },
})
export const common: Operation[] = [
  {
    id: 'health.live',
    method: 'GET',
    path: '/health/live',
    summary: 'Проверить процесс',
    scope: 'public',
    response: z.strictObject({ status: z.literal('live') }),
    examples: [{ result: { status: 'live' } }, errorCase(500, 'INTERNAL_ERROR')],
  },
  {
    id: 'health.ready',
    method: 'GET',
    path: '/health/ready',
    summary: 'Проверить базу и версию схемы',
    scope: 'public',
    response: z.strictObject({ status: z.literal('ready') }),
    examples: [{ result: { status: 'ready' } }, errorCase(503, 'DEPENDENCY_UNAVAILABLE')],
  },
  {
    id: 'system.metrics',
    method: 'GET',
    path: '/metrics',
    summary: 'Получить метрики Prometheus',
    scope: 'metrics',
    format: 'text/plain',
    response: z.string(),
    examples: [{ result: '# TYPE kontur_http_requests_total counter' }, errorCase(404, 'NOT_FOUND')],
  },
  {
    id: 'auth.options',
    method: 'GET',
    path: api + '/auth/options',
    summary: 'Получить доступные способы входа',
    scope: 'public',
    response: z.strictObject({ demo_enabled: z.boolean() }),
    examples: [{ result: { demo_enabled: false } }, { result: { demo_enabled: true } }],
  },
]
export const operations: Operation[] = [...common]
export const hasCommandKey = (op: Operation) =>
  op.method !== 'GET' &&
  !op.read &&
  op.scope !== 'public' &&
  op.scope !== 'optional_identity' &&
  op.id !== 'auth.logout'
export const successStatus = (op: Operation) => op.status ?? 200
export const toFastifyPath = (op: Operation) => op.path.replace(/\{([a-z_]+)\}/g, ':$1')
export function getOperation(id: string): Operation {
  const op = operations.find((o) => o.id === id)
  if (!op) throw new Error('Undefined API operation: ' + id)
  return op
}
