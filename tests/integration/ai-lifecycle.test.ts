import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aiRuntime } from '../../packages/adapters/src/ai-runtime.js'
import { expireAi } from '../../packages/domain/src/ai-lifecycle.js'
import { claimInference, finishInference } from '../../packages/domain/src/ai-worker.js'
import { aiRunner } from '../../apps/worker/src/ai.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { AiReport } from '../../packages/contracts/src/ai-sessions.js'
import type { AiSummary } from '../../packages/contracts/src/ai-model.js'
import { smoke } from '../fixtures/api.js'
import { chatAnswer } from '../fixtures/ollama.js'
import { aiDesk, approve, byId, sessions, notes, sampleTasks, agent, edits } from '../fixtures/ai-session.js'
import { call, post, patch } from '../fixtures/service-wire.js'

test('X4-01 X4-03: concurrent consumers of the last daily slot, isolated billing per actual rate and no additional charge for replay', async (t) => {
  const f = await aiDesk(t, { daily_requests: 1 })
  const reqs = [post(notes), post(notes)]
  const res = await Promise.all(reqs.map((req) => f.anna.send(sessions, req)))
  assert.deepEqual(res.map((r) => r.statusCode).sort(), [201, 409])
  assert.equal(res.find((r) => r.statusCode === 409)!.json().code, 'QUOTA_EXCEEDED')
  const winner = res.findIndex((r) => r.statusCode === 201)
  await call(f.anna, sessions, reqs[winner], 201)
  assert.equal(await f.run(), 1)
  await f.enable(
    { daily_requests: 2, pricing: { currency: 'RUB', input_per_million: 1, output_per_million: 0 } },
    2,
  )
  const stale = await f.read(res[winner]!.json().id)
  assert.equal(stale.failure, 'UNAVAILABLE')
  assert.equal(stale.review, null)
  f.reply(() => chatAnswer({ invalid: true }))
  const invalid = await f.generate()
  assert.equal(invalid.failure, 'INVALID_RESPONSE')
  const report = await call<AiReport>(f.anna, '/organization/ai/usage')
  assert.equal(report.daily_requests, 2)
  assert.equal(report.data[0]!.requests, 2)
  assert.equal(report.data[0]!.metered, 2)
  assert.equal(report.data[0]!.cost, '0.912625')
  await call(f.ivan, '/organization/ai/usage', {}, 403)
  assert.equal(f.peer.calls.length, 2)
})

test('X4-01 X4-03: cancellation before dispatch, in flight, and at review is terminal. A late reply is metered but never stored', async (t) => {
  const f = await aiDesk(t)
  const first = await f.start()
  const cancel = post({}, first.version)
  const firstPath = byId(first.id) + '/cancel'
  const result = await call(f.anna, firstPath, cancel)
  assert.deepEqual(await call(f.anna, firstPath, post({}, 1)), result)
  assert.equal(await f.run(), 0)
  assert.equal(f.peer.calls.length, 0)
  const second = await f.start()
  let live = ''
  f.reply(async () => {
    const running = await f.read(second.id)
    live = running.state
    await call(f.anna, byId(second.id) + '/cancel', post({}, running.version))
    return chatAnswer(sampleTasks())
  })
  assert.equal(await f.run(), 1)
  assert.equal(live, 'RUNNING')
  const stopped = await f.read(second.id)
  assert.equal(stopped.state, 'CANCELLED')
  assert.equal(stopped.review, null)
  f.answer(sampleTasks(1))
  const third = await f.generate()
  const path = byId(third.id)
  await call(f.anna, path + '/cancel', post({}, 1), 412)
  await call(f.anna, path + '/cancel', post({}, third.version))
  await call(f.anna, path + '/apply', approve(third), 409)
  const report = await call<AiReport>(f.anna, '/organization/ai/usage')
  assert.equal(report.daily_requests, 3)
  assert.equal(report.data[0]?.metered, 2)
  assert.equal(report.data[0]?.cost, '1.825000')
  const list = await call<{ data: AiSummary[]; next_cursor: string }>(f.anna, sessions + '?limit=2')
  assert.equal(list.data.length, 2)
  assert.ok(list.next_cursor)
  const next = await call<{ data: AiSummary[] }>(
    f.anna,
    sessions + '?limit=2&cursor=' + encodeURIComponent(list.next_cursor),
  )
  assert.deepEqual(
    next.data.map((row) => row.id),
    [first.id],
  )
  await withTenant(f.db, smoke.north, async (tx) => {
    const rows = await tx.selectFrom('ai_sessions').selectAll().execute()
    assert.ok(rows.every((r) => r.state === 'CANCELLED' && r.request === null && r.review === null))
    assert.equal((await tx.selectFrom('ai_proposals').selectAll().execute()).length, 1)
  })
})

test('X4-01 X4-03: enforce 30 minute review, erase expired data and interrupt a lost worker without a second inference', async (t) => {
  const f = await aiDesk(t, { retention_hours: 2 })
  const session = await f.generate()
  assert.ok(session.review)
  const queued = await f.start()
  const runtime = aiRuntime(f.config)
  const lost = await withTenant(f.db, smoke.north, (tx) => claimInference(tx, smoke.north, runtime))
  assert.ok(lost)
  assert.equal(lost.id, queued.id)
  assert.equal((await f.read(lost.id)).state, 'RUNNING')
  const deadline = new Date(Date.parse(session.review.expires_at) + 1)
  await withTenant(f.db, smoke.north, (tx) => expireAi(tx, deadline))
  assert.equal((await f.read(lost.id)).failure, 'INTERRUPTED')
  assert.equal((await f.read(session.id)).failure, 'EXPIRED')
  await call(f.anna, byId(session.id) + '/apply', approve(session), 409)
  await withTenant(f.db, smoke.north, (tx) =>
    finishInference(tx, smoke.north, runtime, lost, { status: 'TIMEOUT' }),
  )
  assert.equal(await f.run(), 0)
  assert.equal(f.peer.calls.length, 1)
  await f.enable({ retention_hours: 1 }, 2)
  await withTenant(f.db, smoke.north, (tx) => expireAi(tx, new Date(Date.now() + 3600001)))
  await call(f.anna, byId(lost.id), {}, 404)
  await call(f.anna, byId(session.id), {}, 404)
  await withTenant(f.db, smoke.north, async (tx) => {
    assert.equal((await tx.selectFrom('ai_proposals').selectAll().execute()).length, 0)
    assert.equal((await tx.selectFrom('ai_usage').selectAll().execute()).length, 2)
    await expireAi(tx, new Date(Date.now() + 32 * 86400000))
    assert.equal((await tx.selectFrom('ai_usage').selectAll().execute()).length, 0)
  })
})

test('X4-01 X4-03 X4-04 AC-Q2-08: reevaluate at dispatch and after transport, stale content is never exposed', async (t) => {
  const f = await aiDesk(t)
  const a = await f.add('Один'),
    b = await f.add('Два')
  const queued = await f.start(agent(a.id, b.id))
  await call(f.anna, '/issues/' + a.id, patch({ summary: 'Обновлено' }))
  assert.equal(await f.run(), 1)
  assert.equal((await f.read(queued.id)).failure, 'STALE_SOURCE')
  assert.equal(f.peer.calls.length, 0)
  f.reply(async () => {
    await call(f.anna, '/issues/' + b.id, patch({ summary: 'Изменено во время обработки' }))
    return chatAnswer(edits)
  })
  const stale = await f.generate(agent(a.id, b.id))
  assert.equal(stale.failure, 'STALE_SOURCE')
  assert.equal(stale.review, null)
  f.reply(async () => {
    await f.disable()
    return chatAnswer(edits)
  })
  const disabled = await f.generate(agent(a.id, b.id))
  assert.equal(disabled.failure, 'UNAVAILABLE')
  assert.equal(disabled.review, null)
  await f.enable({}, 3)
  for (const status of ['TIMEOUT', 'CANCELLED', 'UNAVAILABLE'] as const) {
    const task = await f.start()
    const run = aiRunner(f.db, f.config, async () => ({ status }))
    assert.equal(await run(), 1)
    assert.equal((await f.read(task.id)).failure, status === 'CANCELLED' ? 'INTERRUPTED' : status)
  }
  assert.equal(await f.run(AbortSignal.abort()), 0)
})
