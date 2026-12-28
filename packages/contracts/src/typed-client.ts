import { routes } from './generated/routes.js'
import type { operations } from './generated/api.js'
import { request, type RequestOptions } from './client.js'
type JsonContent<T> = T extends { content: { 'application/json': infer D } }
  ? D
  : T extends { content: { 'application/scim+json': infer S } }
    ? S
    : void
type Input<Op> = Op extends { requestBody: infer Body }
  ? Body extends { content: { 'application/octet-stream': unknown } }
    ? Blob
    : JsonContent<Body>
  : undefined
type ResponseAt<Op, Status extends number> = Op extends { responses: Record<Status, infer Response> }
  ? Response extends { content: { 'text/csv': infer Csv } }
    ? Csv
    : Response extends { content: { 'application/octet-stream': unknown } }
      ? Blob
      : JsonContent<Response>
  : never
type Output<Op> = ResponseAt<Op, 200> | ResponseAt<Op, 201> | ResponseAt<Op, 202> | ResponseAt<Op, 204>
export type RequestBody<Name extends keyof operations> = Input<operations[Name]>
export type ResponseBody<Name extends keyof operations> = Output<operations[Name]>

type Name = keyof typeof routes & keyof operations
type PathOf<N extends Name> = operations[N]['parameters'] extends { path: infer P }
  ? { params: P }
  : { params?: never }
type QueryOf<N extends Name> = operations[N]['parameters'] extends { query?: infer Q }
  ? { query?: Q }
  : { query?: never }
type Precondition<N extends Name> = operations[N]['parameters'] extends { header: { 'If-Match': string } }
  ? { version: number }
  : { version?: number }
type Options<N extends Name> = Omit<RequestOptions, 'method' | 'body' | 'version'> &
  PathOf<N> &
  QueryOf<N> &
  Precondition<N> &
  (RequestBody<N> extends undefined ? { body?: never } : { body: RequestBody<N> })

export function invoke<N extends Name>(name: N, opts: Options<N>): Promise<ResponseBody<N>> {
  const [method, template] = routes[name]
  const { params, query, ...options } = opts
  const path = template.replace(/\{([a-z_]+)\}/g, (_, key: string) => {
    const value = (params as Record<string, unknown> | undefined)?.[key]
    if (typeof value !== 'string' || !value || value === '.' || value === '..')
      throw new Error('Missing or invalid path parameter ' + key)
    return encodeURIComponent(value)
  })
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) search.set(key, String(value))
  }
  return request<ResponseBody<N>>(path + (search.size ? '?' + search.toString() : ''), {
    ...options,
    method,
    ...(name === 'export.file' && { headers: { Accept: '*/*', ...options.headers } }),
    ...(name === 'attachment.content' && {
      headers: { Accept: 'application/octet-stream, application/json', ...options.headers },
    }),
    ...(name === 'job.result' && { headers: { Accept: 'text/csv, application/json', ...options.headers } }),
  })
}
