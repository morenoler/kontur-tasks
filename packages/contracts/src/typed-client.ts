import type { operations } from './generated/api.js'
import { request, type RequestOptions } from './client.js'
type JsonContent<T> = T extends { content: { 'application/json': infer D } } ? D : void
type Input<Op> = Op extends { requestBody: infer Body } ? JsonContent<Body> : undefined
type ResponseAt<Op, Status extends number> = Op extends { responses: Record<Status, infer Response> }
  ? JsonContent<Response>
  : never
type Output<Op> = ResponseAt<Op, 200> | ResponseAt<Op, 201> | ResponseAt<Op, 202> | ResponseAt<Op, 204>
export type RequestBody<Name extends keyof operations> = Input<operations[Name]>
export type ResponseBody<Name extends keyof operations> = Output<operations[Name]>
export function invoke<Name extends keyof operations>(
  name: Name,
  path: string,
  opts: Omit<RequestOptions, 'body'> &
    (RequestBody<Name> extends undefined ? { body?: never } : { body: RequestBody<Name> }),
): Promise<ResponseBody<Name>> {
  if (!name) throw new Error('Missing API operation')
  return request<ResponseBody<Name>>(path, opts)
}
