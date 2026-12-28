import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { call, post } from '../fixtures/service-wire.js'
import { alertFixture } from '../fixtures/ops-incidents.js'
import { smoke } from '../fixtures/api.js'
import { incidentEscalations, tickIncidentEscalations } from '../../packages/domain/src/ops-escalations.js'
import type { AlertSource, Incident } from '../../packages/contracts/src/ops-incidents.js'

test('S2-02 S2-03 AC-S2-01: simultaneous duplicate and subsequent signal share a group; an acknowledgement after six minutes stops escalation to the owner', async (t) => {
  const f = await alertFixture(t)
  const first = f.inputAlert()
  const [a, b] = await Promise.all([f.signal(first), f.signal(first)])
  assert.deepEqual(a, b)
  assert.ok(a.incident_id)
  const other = await f.signal(f.inputAlert({ severity: 'SEV1' }))
  assert.notEqual(other.id, a.id)
  assert.equal(other.incident_id, a.incident_id)
  assert.equal(other.group_id, a.group_id)
  const snapshot = await f.workspace()
  assert.equal(snapshot.groups.data.length, 1)
  assert.equal(snapshot.groups.data[0]!.event_count, 2)
  assert.equal(snapshot.incidents.data.length, 1)
  const d = await f.incident(a.incident_id)
  assert.equal(d.severity, 'SEV1')
  assert.equal(d.events.filter((e) => e.kind === 'FAILURE').length, 2)
  const next = await f.run(smoke.anna, (tx) =>
    tx.selectFrom('incident_details').select('created_at').where('id', '=', d.id).executeTakeFirstOrThrow(),
  )
  const time = (seconds: number) => new Date(next.created_at.getTime() + seconds * 1000)
  await tickIncidentEscalations(f.db, time(360))
  const accepted = await f.command(d, 'ack')
  assert.equal(accepted.state, 'ACKNOWLEDGED')
  assert.ok(accepted.events.some((e) => e.kind === 'ACK'))
  assert.equal(accepted.acknowledged_by?.id, smoke.ivan)
  await tickIncidentEscalations(f.db, time(900))
  const history = await f.run(smoke.anna, (tx, ctx) => incidentEscalations(tx, ctx, d.id))
  assert.deepEqual(
    history.data.map((n) => [n.step, n.result]),
    [
      ['ON_CALL', 'SENT'],
      ['BACKUP', 'SENT'],
      ['OWNER', 'CANCELLED'],
    ],
  )
  const restored = await f.signal(f.inputAlert({ kind: 'RECOVERY' }))
  assert.equal(restored.group_id, a.group_id)
  assert.equal((await f.workspace()).groups.data.length, 0)
  assert.equal((await f.incident(d.id)).state, 'ACKNOWLEDGED')
  const again = await f.signal(first)
  assert.deepEqual(again, a)
  const repeated = await f.signal(f.inputAlert())
  assert.notEqual(repeated.incident_id, d.id)
  assert.notEqual(repeated.group_id, a.group_id)
})

test('S2-02: low severity signals require a responder command and a replay keeps the original response', async (t) => {
  const f = await alertFixture(t)
  const low = f.inputAlert({ severity: 'SEV4' })
  const a = await f.signal(low)
  assert.equal(a.incident_id, null)
  await f.signal(f.inputAlert({ severity: 'SEV3' }))
  const group = (await f.workspace()).groups.data[0]!
  const path = '/ops/alert-groups/' + group.id + '/incidents'
  assert.equal((await f.agent.send(path, post({}, 1))).statusCode, 412)
  const cmd = post({}, group.version)
  const d = await call<Incident>(f.agent, path, cmd, 201)
  assert.equal((await call<Incident>(f.agent, path, cmd, 201)).id, d.id)
  assert.equal(d.severity, 'SEV3')
  assert.deepEqual(await f.signal(low), a)
  const newer = (await f.workspace()).groups.data[0]!
  assert.equal((await f.agent.send(path, post({}, newer.version))).statusCode, 409)
  await f.signal(f.inputAlert({ fingerprint: 'other', severity: 'SEV3' }))
  const page = await f.workspace('?limit=1')
  assert.ok(page.groups.next_cursor)
  const rest = await f.workspace(
    '?section=groups&limit=1&cursor=' + encodeURIComponent(page.groups.next_cursor),
  )
  assert.notEqual(page.groups.data[0]!.id, rest.groups.data[0]!.id)
  const accepted = await f.command(d, 'ack')
  const recovered = await f.command(accepted, 'recover')
  assert.equal((await f.agent.send('/issues/' + d.issue.id)).json().status.category, 'IN_PROGRESS')
  assert.equal((await f.command(recovered, 'close')).state, 'CLOSED')
  assert.equal((await f.agent.send('/issues/' + d.issue.id)).json().status.category, 'DONE')
})

test('S2-02: HMAC verification, disabled sources, cross-service spoofing and management permissions', async (t) => {
  const f = await alertFixture(t)
  const { source, deliver, admin, agent, customer, path, inputAlert } = f
  const alert = inputAlert()
  assert.equal((await agent.send(path + '/sources')).statusCode, 403)
  assert.equal((await customer.send(path + '/workspace')).statusCode, 403)
  const list = await call<{ data: AlertSource[] }>(admin, path + '/sources')
  assert.equal(list.data[0]!.signing_secret, undefined)
  assert.equal(
    (await call<AlertSource>(admin, path + '/sources', f.sourceCmd, 201)).signing_secret,
    undefined,
  )
  for (const headers of [
    { 'x-signature': 'wrong' },
    { 'x-connection-id': randomUUID() },
    { 'x-connection-id': 'x' },
    { 'x-timestamp': '1' },
  ] as Record<string, string>[])
    assert.equal((await deliver(alert, headers)).statusCode, 401)
  assert.equal((await deliver(alert, { cookie: 'a=b' })).statusCode, 403)
  assert.equal((await deliver({ ...alert, service_id: randomUUID() })).statusCode, 403)
  assert.equal((await deliver('{')).statusCode, 400)
  assert.equal((await deliver({})).statusCode, 422)
  assert.equal((await deliver({ ...alert, kind: 'RECOVERY' })).statusCode, 409)
  assert.equal((await f.workspace()).groups.data.length, 0)
  const remove = '/ops/sources/' + source.id
  assert.equal((await agent.send(remove, { method: 'DELETE', version: 1 })).statusCode, 403)
  const revoked = await call<AlertSource>(admin, remove, { method: 'DELETE', version: source.version })
  assert.equal(revoked.active, false)
  assert.equal((await deliver(alert)).statusCode, 401)
  assert.equal((await admin.send(remove, { method: 'DELETE', version: revoked.version })).statusCode, 409)
})
