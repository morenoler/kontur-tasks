import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withTenant } from '../../packages/db/src/index.js'
import {
  moduleCodes,
  presets,
  type Feature,
  type ProfileSettings,
} from '../../packages/contracts/src/features.js'
import { expireAi } from '../../packages/domain/src/ai-lifecycle.js'
import { dialogueDesk, answer } from '../fixtures/dialogue.js'
import { smoke } from '../fixtures/api.js'
import { call, put, post } from '../fixtures/service-wire.js'
import { chatAnswer } from '../fixtures/ollama.js'

const plan = '/organization/features'
function custom(maximum: number, version = 1, omit?: Feature) {
  return put(
    {
      profile: 'CUSTOM',
      modules: moduleCodes.filter((code) => code !== omit),
      limits: { ...presets.SCALE.limits, AI_REQUESTS: maximum },
    },
    version,
  )
}

test('S1-10 AC-S1-04 X4-01: two dialogues race for the last monthly slot, daily exhaustion keeps the existing ticket preview usable', async (t) => {
  const f = await dialogueDesk(t, { monthly_dialogs: 1, daily_requests: 1 })
  await f.publish()
  const jobs = await Promise.all([f.begin(), f.begin()])
  const chosen = jobs.find((job) => job.state === 'QUEUED')!
  const other = jobs.find((job) => job.state === 'REVIEW')!
  assert.ok(chosen && other)
  assert.equal((await f.read(other.id)).reason, 'LIMIT')
  assert.equal(await f.runAi(), 1)
  const first = await f.read(chosen.id)
  assert.equal(first.state, 'ANSWERED')
  const next = await f.read((await f.next(first)).id)
  assert.equal(next.reason, 'LIMIT')
  assert.equal(next.turns.length, 2)
  assert.equal((await f.usage()).daily_requests, 1)
  assert.equal((await f.usage()).monthly_dialogs, 1)
  assert.equal(await f.runAi(), 0)
  await f.confirm(next)
  await f.confirm(other)
  assert.equal((await f.usage()).monthly_dialogs, 1)
})

test('S1-10 X3-02 X4-01: rejected SQL and daily quotas roll back only the reservation. Turning off the module cancels dispatch even after reactivation', async (t) => {
  const f = await dialogueDesk(t, { daily_requests: 1 })
  await f.publish()
  await call(f.admin, plan, custom(0))
  const blocked = await f.read((await f.begin()).id)
  assert.equal(blocked.reason, 'LIMIT')
  assert.ok(blocked.draft)
  assert.equal((await f.usage()).monthly_dialogs, 0)
  assert.equal((await f.usage()).daily_requests, 0)
  await f.confirm(blocked)
  await call(f.admin, plan, custom(4, 2))
  const second = await f.begin()
  assert.equal(second.state, 'QUEUED')
  const denied = await f.read((await f.begin()).id)
  assert.equal(denied.reason, 'LIMIT')
  assert.equal((await f.usage()).monthly_dialogs, 1)
  assert.equal((await call<ProfileSettings>(f.admin, plan)).usage.AI_REQUESTS, 1)
  await call(f.admin, plan, custom(4, 3, 'AI'))
  const pending = await f.read(second.id)
  assert.equal(pending.reason, 'UNAVAILABLE')
  await f.confirm(pending)
  await call(f.admin, plan, custom(4, 4))
  assert.equal(await f.runAi(), 0)
  assert.equal(f.peer.calls.length, 0)
  assert.equal((await f.usage()).daily_requests, 1)
  await f.enable({ monthly_dialogs: 0 }, 2)
  assert.equal((await f.read((await f.begin()).id)).reason, 'LIMIT')
})

test('S1-10 AC-S1-04 AC-Q2-08: specialist requested in flight wins over inference. Late response contributes only to the bill', async (t) => {
  const f = await dialogueDesk(t)
  await f.publish()
  const job = await f.begin()
  let state = ''
  f.reply(async () => {
    const live = await f.read(job.id)
    state = live.state
    const review = await f.transfer(live)
    await f.confirm(review, [live.turns[0]!.id])
    return chatAnswer(answer)
  })
  assert.equal(await f.runAi(), 1)
  assert.equal(state, 'RUNNING')
  const result = await f.read(job.id)
  assert.equal(result.state, 'TRANSFERRED')
  assert.equal(result.reason, 'BY_CUSTOMER')
  assert.ok(result.request)
  assert.equal(result.turns[0]?.answer, null)
  assert.deepEqual((await f.transcript(result.request.id)).turns, result.turns)
  assert.equal((await f.usage()).monthly_dialogs, 1)
  assert.equal((await f.usage()).data[0]?.metered, 1)
  assert.equal((await f.transfer(job)).state, 'TRANSFERRED')
  assert.equal(await f.runAi(), 0)
})

test('S1-10: interrupted worker, invalid provider output and unavailable model produce manual handoff without a second inference', async (t) => {
  const f = await dialogueDesk(t)
  await f.publish()
  const job = await f.begin()
  await withTenant(f.db, smoke.north, (tx) => expireAi(tx, new Date(Date.now() + 91000)))
  assert.equal((await f.read(job.id)).reason, 'UNAVAILABLE')
  assert.equal(await f.runAi(), 0)
  for (const result of [
    { ref: 'A1', quote: 'У вас восемь заказов' },
    { ref: 'A2', quote: answer.quote },
    { ...answer, url: 'https://invalid.test' },
    { ref: 'NONE', quote: '' },
  ]) {
    f.reply(() => chatAnswer(result))
    const next = await f.begin()
    await f.runAi()
    const draft = await f.read(next.id)
    assert.equal(draft.state, 'REVIEW')
    assert.equal(draft.reason, 'NO_SOURCE')
    assert.equal(draft.turns[0]?.answer, null)
  }
  f.reply((_, res) => res.writeHead(503).end())
  const last = await f.begin()
  await f.runAi()
  const draft = await f.read(last.id)
  assert.equal(draft.reason, 'UNAVAILABLE')
  const ticket = await f.confirm(draft)
  assert.ok(ticket.key)
  assert.equal((await f.usage()).monthly_dialogs, 6)
  assert.equal((await f.usage()).data[0]!.metered, 4)
  assert.equal(f.peer.calls.length, 5)
  await withTenant(f.db, smoke.north, (tx) => expireAi(tx, new Date(Date.now() + 25 * 3600000)))
  await call(f.customer, '/portal/help/dialogues/' + job.id, {}, 404)
  await call(
    f.customer,
    '/portal/help/dialogues/' + job.id + '/confirm',
    post({ ...f.input, shared_turn_ids: [] }, 1),
    404,
  )
  assert.deepEqual(await f.confirm(draft), ticket)
})
