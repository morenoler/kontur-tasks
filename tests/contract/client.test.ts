import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { invoke } from '../../packages/contracts/src/typed-client.js'
import { ApiError } from '../../packages/contracts/src/client.js'

test('A3-01 A3-02 A3-03 A3-05: generated client fills URL, method, version, csrf and typed errors', async (t) => {
  const id = randomUUID()
  const key = randomUUID()
  const fetch = t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init: RequestInit) => {
    const headers = new Headers(init.headers)
    assert.equal(init.credentials, 'same-origin')
    if (init.method === 'PATCH') {
      assert.equal(input, '/api/v1/tenants/' + id + '/members/' + id)
      assert.equal(headers.get('if-match'), '"7"')
      assert.equal(headers.get('x-csrf-token'), 'csrf')
      assert.equal(headers.get('idempotency-key'), key)
      assert.equal(init.body, '{"state":"DISABLED"}')
      return Response.json(
        { code: 'STALE_VERSION', message: 'Обновите запись', trace_id: id },
        { status: 412 },
      )
    }
    assert.equal(input, '/api/v1/tenants/' + id + '/members?limit=2&q=A%26B')
    return Response.json({ data: [], next_cursor: null, has_more: false })
  })
  const page = await invoke('organization.members', {
    params: { tenant_id: id },
    query: { limit: 2, q: 'A&B' },
  })
  assert.equal(page.has_more, false)
  await assert.rejects(
    invoke('organization.editMember', {
      params: { tenant_id: id, id },
      version: 7,
      body: { state: 'DISABLED' },
      csrfToken: 'csrf',
      idempotencyKey: key,
    }),
    (e) => e instanceof ApiError && e.status === 412 && e.code === 'STALE_VERSION' && e.trace_id === id,
  )
  assert.equal(fetch.mock.callCount(), 2)
})

test('A3-01 W2-03: generated upload and download use raw binary bodies, headers and validators', async (t) => {
  const params = { tenant_id: randomUUID(), id: randomUUID() }
  const data = new Blob([new Uint8Array([0, 1, 2, 255])])
  t.mock.method(globalThis, 'fetch', async (_input: RequestInfo | URL, init: RequestInit) => {
    const headers = new Headers(init.headers)
    if (init.method === 'PUT') {
      assert.equal(headers.get('Content-Type'), 'application/octet-stream')
      assert.equal(headers.get('If-Match'), '"1"')
      assert.equal(init.body, data)
      return new Response(null, { status: 204 })
    }
    assert.match(headers.get('Accept') ?? '', /octet-stream/)
    return new Response(data, { headers: { 'Content-Type': 'application/octet-stream' } })
  })
  await invoke('attachment.upload', { params, body: data, version: 1 })
  const result = await invoke('attachment.content', { params })
  assert.deepEqual(await result.arrayBuffer(), await data.arrayBuffer())
})
