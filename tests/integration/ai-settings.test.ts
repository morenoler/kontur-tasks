import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { aiRuntime } from '../../packages/adapters/src/ai-runtime.js'
import { type AiSettings, type AiOptions } from '../../packages/contracts/src/ai-settings.js'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { asMember } from '../../packages/domain/src/context.js'
import { readAiSettings } from '../../packages/domain/src/ai-settings.js'
import { aiFixture, aiPath, policy } from '../fixtures/ai.js'
import { apiFixture, smoke } from '../fixtures/api.js'
import { call, put } from '../fixtures/service-wire.js'

test('X4-01: disabled without runtime and unable to redirect credentials or pick an unknown deployment', async (t) => {
  const f = await apiFixture(t)
  const user = await f.login()
  const expected = { enabled: false, available: false, version: 1, models: [], policy: null }
  assert.deepEqual(await call(user, aiPath), expected)
  await call(user, aiPath, put({ enabled: true, policy }), 422)
  assert.deepEqual(await call(user, '/ai/options'), {
    available: false,
    field_types: [],
    allowed_actions: [],
    projects: [],
  })
})

test('X4-01 AC-Q2-08: administrator selects projects and fields, deployment change suspends transfer, disable is instant', async (t) => {
  const f = await aiFixture(t)
  const disabled = await call<AiSettings>(f.anna, aiPath)
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.available, false)
  assert.equal(disabled.policy, null)
  assert.deepEqual(
    disabled.models.map((m) => m.model),
    [policy.model, 'second'],
  )
  await call(f.ivan, aiPath, {}, 403)
  await call(f.ivan, aiPath, put({ enabled: true, policy }), 403)
  for (const bad of [
    { model: 'missing' },
    { url: 'https://unapproved.invalid' },
    { field_types: [] },
    { field_types: ['SECRET'] },
    { project_ids: [] },
    { project_ids: [p.south] },
    { project_ids: [p.north, p.north] },
    { allowed_actions: ['GRANT'] },
    { retention_hours: 0 },
    { monthly_dialogs: -1 },
    { daily_requests: 0 },
    { max_output_tokens: 100_000 },
    { pricing: { ...policy.pricing, currency: 'rub' } },
  ])
    await call(f.anna, aiPath, put({ enabled: true, policy: { ...policy, ...bad } }), 422)
  const active = await f.enable({ allow_restricted: true })
  assert.equal(active.version, 2)
  assert.equal(active.available, true)
  assert.equal(active.enabled, true)
  assert.doesNotMatch(JSON.stringify(active), /127\.0\.0\.1|test-credential|deployment/)
  const options = await call<AiOptions>(f.ivan, '/ai/options')
  assert.deepEqual(
    options.projects.map((p) => [p.id, p.can_share_restricted]),
    [[p.north, false]],
  )
  assert.deepEqual(options.field_types, policy.field_types)
  assert.ok(options.available)
  assert.equal((await call<AiOptions>(f.anna, '/ai/options')).projects[0]!.can_share_restricted, false)
  await call(f.anna, aiPath, put({ enabled: false }), 412)
  const subject = { tenant_id: smoke.north, user_id: smoke.anna, trace_id: randomUUID() }
  for (const override of [{ AI_OLLAMA_URL: 'http://127.0.0.1:11435' }, { AI_OLLAMA_MODELS: 'second' }]) {
    const changed = await asMember(f.db, subject, (tx, ctx) =>
      readAiSettings(tx, ctx, aiRuntime({ ...f.config, ...override })),
    )
    assert.equal(changed.available, false)
    assert.equal(changed.enabled, true)
  }
  const off = await f.disable()
  assert.equal(off.version, 3)
  assert.ok(!off.enabled && !off.available)
  assert.deepEqual(off.policy, active.policy)
  assert.equal((await call<AiOptions>(f.ivan, '/ai/options')).available, false)
  assert.doesNotMatch(f.logs.join(' '), /test-credential/)
})
