import assert from 'node:assert/strict'
import { test } from 'node:test'
import { post } from '../fixtures/workflow.js'
import { serviceFixture } from '../fixtures/service.js'
import type { ServiceRequest, PortalRequest } from '../../packages/contracts/src/service.js'

test('S1-01 S1-03: extra forms have separate visibility, response author, version checks and W3 validation', async (t) => {
  const f = await serviceFixture(t)
  const initial = await f.create()
  const a = '/service/requests/' + initial.id,
    p = '/portal/help/requests/' + initial.id
  const request = (await f.agent.send(a)).json<ServiceRequest>()
  const form_revision_id = f.input.form_revision_id
  const note = await f.agent.send(
    a + '/forms',
    post({ visibility: 'INTERNAL', form_revision_id }, request.version),
  )
  assert.equal(note.statusCode, 200, note.body)
  const internal = note.json<ServiceRequest>().forms[0]!
  const path = '/forms/' + internal.id + '/answers'
  assert.equal(
    (await f.customer.send(p + path, post({ answers: f.input.answers }, internal.version))).statusCode,
    404,
  )
  const done = await f.agent.send(
    a + path,
    post({ answers: { summary: 'Проверить накладную' } }, internal.version),
  )
  assert.equal(done.statusCode, 200, done.body)
  assert.deepEqual((await f.customer.send(p)).json(), initial)
  assert.equal(
    (await f.agent.send(a + '/forms', post({ visibility: 'SHARED', form_revision_id }, request.version)))
      .statusCode,
    412,
  )
  const published = await f.agent.send(
    a + '/forms',
    post({ visibility: 'SHARED', form_revision_id }, done.json().version),
  )
  assert.equal(published.statusCode, 200, published.body)
  const client = (await f.customer.send(p)).json<PortalRequest>()
  assert.equal(client.forms.length, 1)
  assert.ok(!JSON.stringify(client).includes('накладную'))
  const item = client.forms[0]!
  assert.equal(item.can_answer, true)
  const submit = '/forms/' + item.id + '/answers'
  assert.equal(
    (await f.agent.send(a + submit, post({ answers: f.input.answers }, item.version))).statusCode,
    404,
  )
  assert.equal(
    (await f.second.send(p + submit, post({ answers: f.input.answers }, item.version))).statusCode,
    404,
  )
  const bad = await f.customer.send(p + submit, post({ answers: { secret: 'injected' } }, item.version))
  assert.equal(bad.statusCode, 422, bad.body)
  const stored = await f.customer.send(p + submit, post({ answers: f.input.answers }, item.version))
  assert.equal(stored.statusCode, 200, stored.body)
  const finished = stored.json<PortalRequest>().forms[0]!
  assert.deepEqual(finished.answers, f.input.answers)
  assert.equal(finished.can_answer, false)
  assert.equal(
    (await f.customer.send(p + submit, post({ answers: f.input.answers }, item.version))).statusCode,
    412,
  )
  assert.equal(
    (await f.customer.send(p + submit, post({ answers: f.input.answers }, finished.version))).statusCode,
    409,
  )
  assert.equal((await f.agent.send(a)).json<ServiceRequest>().forms.length, 2)
})
