import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import type { AiReceipt, AiSession } from '../../packages/contracts/src/ai-model.js'
import type { AiReport } from '../../packages/contracts/src/ai-sessions.js'
import { withTenant } from '../../packages/db/src/index.js'
import { smoke } from '../fixtures/api.js'
import { aiDesk, approve, byId, sessions, notes } from '../fixtures/ai-session.js'
import { call, post } from '../fixtures/service-wire.js'

test('X4-01 X4-02 X4-03 X4-04 AC-X4-01: five proposed tasks, two selected, concurrent apply and replay insert only two', async (t) => {
  const f = await aiDesk(t)
  const similar = await f.add('Подключение клиента 1')
  const create = post(notes)
  const job = await call<AiReceipt>(f.anna, sessions, create, 201)
  assert.deepEqual(await call(f.anna, sessions, create, 201), job)
  const url = byId(job.id)
  await call(f.ivan, url, {}, 404)
  await call(f.ivan, url + '/cancel', post({}, 1), 404)
  assert.equal((await f.read(job.id)).state, 'CREATED')
  assert.equal(
    (await Promise.all([f.run(), f.run()])).reduce((a, b) => a + b),
    1,
  )
  const session = await f.read(job.id)
  assert.equal(session.state, 'AWAITING_REVIEW', String(session.failure))
  assert.equal(session.version, 3)
  assert.ok(session.review)
  assert.equal(session.review.diff.length, 5)
  assert.ok(Date.parse(session.review.expires_at) > Date.now() + 29 * 60000)
  const action = session.review.diff[0]!
  assert.ok(action.kind === 'CREATE')
  assert.equal(action.similar[0]?.id, similar.id)
  assert.deepEqual(action.missing, ['Исполнитель'])
  assert.equal(f.peer.calls.length, 1)
  assert.doesNotMatch(
    JSON.stringify(f.peer.calls[0]!.packet),
    new RegExp(similar.id + '|' + smoke.north + '|Подключение клиента 1|test-credential'),
  )
  const count = () =>
    withTenant(f.db, smoke.north, async (tx) => (await tx.selectFrom('issues').select('id').execute()).length)
  assert.equal(await count(), 1)
  const apply = approve(session, [1, 3])
  const path = url + '/apply'
  await call(f.ivan, path, apply, 404)
  await call(f.anna, path, post({ ...apply.body, digest: '0'.repeat(64) }, 3), 409)
  await call(f.anna, path, post({ ...apply.body, selected_action_ids: [randomUUID()] }, 3), 422)
  await call(f.anna, path, post(apply.body, 2), 412)
  assert.equal(await count(), 1)
  const [first, second] = await Promise.all([
    call<AiReceipt>(f.anna, path, apply),
    call<AiReceipt>(f.anna, path, approve(session, [3, 1])),
  ])
  assert.deepEqual(first, second)
  assert.equal(first.state, 'APPLIED')
  assert.deepEqual(await call(f.anna, path, apply), first)
  await call(f.anna, path, approve(session, [2]), 409)
  await call(f.anna, url + '/cancel', post({}, first.version), 409)
  assert.equal(await count(), 3)
  const saved = await f.read(job.id)
  assert.equal(saved.review, null)
  assert.equal(saved.results.length, 2)
  const created = await Promise.all(saved.results.map((r) => f.issue(r.issue_id!)))
  assert.deepEqual(created.map((i) => i.summary).sort(), ['Подключение клиента 2', 'Подключение клиента 4'])
  const ledger = await call<AiReport>(f.anna, '/organization/ai/usage')
  assert.equal(ledger.daily_requests, 1)
  assert.equal(ledger.monthly_dialogs, 0)
  assert.equal(ledger.data[0]?.metered, 1)
  assert.equal(ledger.data[0]?.input_tokens, 125)
  assert.equal(ledger.data[0]?.output_tokens, 50)
  assert.equal(ledger.data[0]?.cost, '0.912500')
  const listed = await call<{ data: AiSession[] }>(f.anna, sessions)
  assert.equal(listed.data[0]?.state, 'APPLIED')
  assert.equal((await call<{ data: AiSession[] }>(f.ivan, sessions)).data.length, 0)
  await withTenant(f.db, smoke.north, async (tx) => {
    assert.equal((await tx.selectFrom('ai_approvals').select('id').execute()).length, 2)
    const record = await tx.selectFrom('ai_sessions').selectAll().executeTakeFirstOrThrow()
    assert.equal(record.request, null)
    assert.equal(record.review, null)
    const proposals = await tx.selectFrom('ai_proposals').select('action').execute()
    assert.ok(proposals.every((p) => p.action === null))
  })
  assert.doesNotMatch(f.logs.join(' '), /discard-private-data|Выдели пять задач|test-credential/)
})
