import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Browser } from './api.js'
type Options = Parameters<Browser['send']>[1]
export const post = (body: unknown = {}, version?: number) => ({
  method: 'POST' as const,
  key: randomUUID(),
  body,
  version,
})
export const patch = (body: unknown, version = 1) => ({ ...post(body, version), method: 'PATCH' as const })
export const put = (body: unknown, version = 1) => ({ ...post(body, version), method: 'PUT' as const })
export async function call<T>(user: Browser, path: string, input: Options = {}, status = 200) {
  const res = await user.send(path, input)
  assert.equal(
    res.statusCode,
    status,
    path + ' ' + (res.statusCode >= 400 ? res.body.slice(0, 800) : res.statusCode),
  )
  return res.json<T>()
}
