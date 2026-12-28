import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { aiRuntime } from '../../packages/adapters/src/ai-runtime.js'
import { asMember } from '../../packages/domain/src/context.js'
import { requireAi } from '../../packages/domain/src/ai-settings.js'
import {
  chargeDialogue,
  recordUsage,
  reserveRequest,
  usageReport,
} from '../../packages/domain/src/ai-usage.js'
import { withTenant } from '../../packages/db/src/index.js'
import { aiFixture } from '../fixtures/ai.js'
import { smoke } from '../fixtures/api.js'

test('X4-01 X3-02 S1-10: repeated reservations share one ledger and a late response keeps the agreed price', async (t) => {
  const f = await aiFixture(t)
  await f.enable({ daily_requests: 3, monthly_dialogs: 1 })
  const subject = { tenant_id: smoke.north, user_id: smoke.anna, trace_id: randomUUID() }
  const read = () => asMember(f.db, subject, usageReport)
  const current = () => asMember(f.db, subject, (tx, ctx) => requireAi(tx, ctx, aiRuntime(f.config)))
  const policy = await current()
  const requestId = randomUUID(),
    dialogId = randomUUID()
  const reserve = (id: string) =>
    withTenant(f.db, smoke.north, (tx) => reserveRequest(tx, subject, policy, id, 'PORTAL'))
  const dialog = (id: string) =>
    withTenant(f.db, smoke.north, (tx) => chargeDialogue(tx, subject, policy, id))
  await reserve(requestId)
  await assert.rejects(reserve(requestId), { code: 'KEY_REUSED' })
  assert.deepEqual(await Promise.all([dialog(dialogId), dialog(dialogId)]), [true, true])
  assert.equal(await dialog(randomUUID()), false)
  const initial = await read()
  assert.equal(initial.daily_requests, 1)
  assert.equal(initial.monthly_dialogs, 1)
  assert.equal(initial.data[0]?.metered, 0)
  const changed = await f.enable(
    { pricing: { currency: 'USD', input_per_million: 1, output_per_million: 2 } },
    policy.version,
  )
  await assert.rejects(reserve(randomUUID()), { code: 'CONFLICT' })
  assert.equal(await dialog(randomUUID()), false)
  const newer = await current()
  assert.equal(newer.version, changed.version)
  await f.disable(changed.version)
  await assert.rejects(
    withTenant(f.db, smoke.north, (tx) => reserveRequest(tx, subject, newer, randomUUID(), 'WORKSPACE')),
    { code: 'CONFLICT' },
  )
  assert.equal(
    await withTenant(f.db, smoke.north, (tx) => chargeDialogue(tx, subject, newer, randomUUID())),
    false,
  )
  await withTenant(f.db, smoke.south, (tx) =>
    recordUsage(tx, requestId, { input_tokens: 1, output_tokens: 1 }),
  )
  await withTenant(f.db, smoke.north, (tx) => recordUsage(tx, requestId))
  assert.equal((await read()).data[0]?.metered, 0)
  await withTenant(f.db, smoke.north, (tx) =>
    recordUsage(tx, requestId, { input_tokens: 400, output_tokens: 100 }),
  )
  await withTenant(f.db, smoke.north, (tx) =>
    recordUsage(tx, requestId, { input_tokens: 200, output_tokens: 200 }),
  )
  const result = await read()
  assert.equal(result.daily_requests, 1)
  assert.equal(result.monthly_dialogs, 1)
  assert.equal(result.data.length, 1)
  const row = result.data[0]!
  assert.equal(row.metered, 1)
  assert.equal(row.input_tokens, 400)
  assert.equal(row.output_tokens, 100)
  assert.equal(row.currency, 'RUB')
  assert.equal(row.cost, '2.200000')
})

test('X4-01 X3-02: concurrent portal and workspace reservations share the last daily slot across channels', async (t) => {
  const f = await aiFixture(t)
  await f.enable({ daily_requests: 1 })
  const subject = { tenant_id: smoke.north, user_id: smoke.anna, trace_id: randomUUID() }
  const policy = await asMember(f.db, subject, (tx, ctx) => requireAi(tx, ctx, aiRuntime(f.config)))
  const attempts = await Promise.allSettled(
    (['PORTAL', 'WORKSPACE'] as const).map((channel) =>
      withTenant(f.db, smoke.north, (tx) => reserveRequest(tx, subject, policy, randomUUID(), channel)),
    ),
  )
  assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 1)
  const failure = attempts.find((result) => result.status === 'rejected')
  assert.equal(failure?.reason.code, 'QUOTA_EXCEEDED')
  const report = await asMember(f.db, subject, usageReport)
  assert.equal(report.daily_requests, 1)
  assert.equal(report.monthly_dialogs, 0)
  assert.equal(report.data[0]?.metered, 0)
})
