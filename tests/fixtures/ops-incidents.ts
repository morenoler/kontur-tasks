import type { TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { opsFixture } from './ops.js'
import { signWebhook } from '../../packages/adapters/src/integration-security.js'
import { smoke } from './api.js'
import { call, post, put } from './service-wire.js'
import type {
  AlertSource,
  AlertResult,
  AlertInput,
  Incident,
  OpsWorkspace,
} from '../../packages/contracts/src/ops-incidents.js'

export async function alertFixture(t: TestContext) {
  const f = await opsFixture(t)
  const path = '/ops/services/' + f.service_id
  const create = post({ name: 'Датчик доступности' })
  const source = await call<AlertSource>(f.admin, path + '/sources', create, 201)
  assert.ok(source.signing_secret)
  const input = (changes: Partial<AlertInput> = {}): AlertInput => ({
    service_id: f.service_id,
    external_event_id: randomUUID(),
    severity: 'SEV2',
    kind: 'FAILURE',
    summary: 'Очередь платежей недоступна',
    fingerprint: 'queue',
    occurred_at: new Date().toISOString(),
    ...changes,
  })
  const deliver = (
    body: unknown,
    headers: Record<string, string> = {},
    target = source,
    at = Math.floor(Date.now() / 1000),
  ) => {
    const raw = typeof body === 'string' ? body : JSON.stringify(body)
    return f.server.inject({
      method: 'POST',
      url: '/api/v1/tenants/' + smoke.north + '/ops/alerts',
      payload: raw,
      headers: {
        'content-type': 'application/json',
        'x-connection-id': target.id,
        'x-timestamp': String(at),
        'x-signature': signWebhook(target.signing_secret!, Buffer.from(raw), at),
        ...headers,
      },
    })
  }
  const signal = async (body: AlertInput, target = source) => {
    const result = await deliver(body, {}, target)
    assert.equal(result.statusCode, 200, result.body)
    return result.json<AlertResult>()
  }
  const workspace = (q = '') => call<OpsWorkspace>(f.agent, path + '/workspace' + q)
  const incident = (id: string) => call<Incident>(f.agent, '/ops/incidents/' + id)
  const command = (d: Incident, operation: string, payload: unknown = {}) =>
    call<Incident>(
      f.agent,
      '/ops/incidents/' + d.id + '/' + operation,
      (operation === 'review' ? put : post)(payload, d.version),
    )
  return {
    ...f,
    path,
    source,
    sourceCmd: create,
    inputAlert: input,
    deliver,
    signal,
    workspace,
    incident,
    command,
  }
}
