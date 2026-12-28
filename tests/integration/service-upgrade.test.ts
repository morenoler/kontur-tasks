import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import type { Feature } from '../../packages/contracts/src/feature-options.js'
import { readCatalog } from '../../packages/db/src/catalog.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import type { Subject } from '../../packages/domain/src/audit.js'
import { asMember } from '../../packages/domain/src/context.js'
import { changeQuota, hasFeature, profileSettings } from '../../packages/domain/src/features.js'
import { createIssue, editIssue } from '../../packages/domain/src/issues.js'
import { temporaryDatabase } from '../fixtures/database.js'
import { installThrough } from '../fixtures/upgrade.js'

const prior = '068_service_brands.sql'
// The SCALE preset shipped at 068 already included the AI feature flag.
// Preserve the historical fixture when future presets change.
const legacy: Feature[] = [
  'FILES',
  'FORMS',
  'AUTOMATION',
  'INTEGRATIONS',
  'CHANNELS',
  'REPORTS',
  'GOALS',
  'PLANS',
  'SANDBOX',
  'IDENTITY',
  'SERVICE',
  'ASSETS',
  'AI',
]
const custom: Feature[] = ['FILES', 'ASSETS', 'SERVICE']
const north = { tenant_id: smoke.north, user_id: smoke.anna, trace_id: randomUUID() }
const south = { tenant_id: smoke.south, user_id: smoke.owner, trace_id: randomUUID() }

test('Q1-07 X3-02 X4-01 S4-01: upgrade from 068 retains tenant isolation, limits, custom choices and queued changes', async (t) => {
  const env = await temporaryDatabase(false)
  t.after(env.close)
  await installThrough(env, prior)
  const { db, config } = env
  await seedSmoke(db, config, randomUUID())
  await seedProjects(db, config)
  async function prepare(member: Subject, project: string, name: string) {
    return asMember(db, member, async (tx, ctx) => {
      const { tenant_id } = member
      const scale = tenant_id === north.tenant_id
      await tx
        .insertInto('tenant_features')
        .values({
          tenant_id,
          profile: scale ? 'SCALE' : 'CUSTOM',
          modules: scale ? legacy : custom,
          version: '5',
        })
        .execute()
      await tx
        .insertInto('quota_counters')
        .values({ tenant_id, resource: 'AI_REQUESTS', maximum: scale ? 25 : 0 })
        .onConflict((c) => c.columns(['tenant_id', 'resource']).doUpdateSet({ maximum: scale ? 25 : 0 }))
        .execute()
      if (scale) assert.equal(await changeQuota(tx, ctx, 'AI_REQUESTS', 7, 'pre-upgrade'), true)
      const bug = await tx
        .selectFrom('issue_types')
        .select('id')
        .where('code', '=', 'BUG')
        .executeTakeFirstOrThrow()
      return createIssue(tx, ctx, project, { type_id: bug.id, summary: name })
    })
  }
  const first = await prepare(north, smokeProjects.north, 'North order')
  const second = await prepare(south, smokeProjects.south, 'South order')
  assert.equal(first.key, 'SHOP-42')
  assert.equal(second.key, first.key)
  assert.notEqual(first.id, second.id)
  await drainOnce(db, { maxPerTenant: 100 })
  const edit = await asMember(db, north, (tx, ctx) =>
    editIssue(tx, ctx, first.id, { description: 'Before migration' }, 1),
  )
  assert.equal(edit.version, 2)
  const queue = () =>
    withTenant(db, north.tenant_id, (tx) =>
      tx
        .selectFrom('deliveries as d')
        .innerJoin('outbox_events as e', 'd.event_id', 'e.id')
        .select(['d.event_id', 'd.state', 'd.attempt', 'e.schema_version'])
        .where('e.aggregate_id', '=', first.id)
        .where('d.consumer', '=', 'journal')
        .orderBy('e.aggregate_version')
        .execute(),
    )
  const before = await queue()
  assert.deepEqual(
    before.map((e) => [e.state, e.schema_version]),
    [
      ['SUCCEEDED', 1],
      ['PENDING', 1],
    ],
  )
  const current = async (member: Subject) => asMember(db, member, profileSettings)
  const scale = await current(north),
    manual = await current(south)
  assert.equal(scale.usage.AI_REQUESTS, 7)
  assert.equal(manual.limits.AI_REQUESTS, 0)
  const catalog = (await readCatalog()).map((m) => m.name)
  const pending = catalog.slice(catalog.indexOf(prior) + 1)
  assert.equal(pending[0], '069_discovery.sql')
  const applied = await Promise.all([env.upgrade(), env.upgrade()])
  assert.deepEqual(applied.flat(), pending)
  assert.equal(applied.filter((run) => run.length > 0).length, 1)
  assert.deepEqual(await env.upgrade(), [])
  assert.deepEqual(await queue(), before)
  const updated = await current(north)
  assert.deepEqual(updated, {
    ...scale,
    version: scale.version + 1,
    modules: [...legacy, 'DISCOVERY', 'PORTFOLIO'],
  })
  assert.deepEqual(await current(south), manual)
  for (const [member, own, other] of [
    [north, edit, second],
    [south, second, edit],
  ] as const) {
    await asMember(db, member, async (tx, ctx) => {
      assert.equal(await hasFeature(tx, ctx, 'DISCOVERY'), member === north)
      assert.equal(await hasFeature(tx, ctx, 'PORTFOLIO'), member === north)
      assert.deepEqual(await tx.selectFrom('ai_settings').select('enabled').execute(), [])
      const issues = await tx
        .selectFrom('issues')
        .select(['id', 'key', 'summary', 'version'])
        .where('key', '=', 'SHOP-42')
        .execute()
      assert.deepEqual(issues, [
        { id: own.id, key: own.key, summary: own.summary, version: String(own.version) },
      ])
      assert.equal(
        await tx.selectFrom('issue_changes').select('id').where('issue_id', '=', other.id).executeTakeFirst(),
        undefined,
      )
    })
  }
  await drainOnce(db, { maxPerTenant: 100 })
  await drainOnce(db, { maxPerTenant: 100 })
  assert.deepEqual(await queue(), [before[0], { ...before[1], state: 'SUCCEEDED', attempt: 1 }])
  const entries = await withTenant(db, north.tenant_id, (tx) =>
    tx
      .selectFrom('event_journal')
      .select('event_id')
      .where('aggregate_id', '=', first.id)
      .orderBy('aggregate_version')
      .execute(),
  )
  assert.deepEqual(
    entries.map((row) => row.event_id),
    before.map((row) => row.event_id),
  )
  await asMember(db, north, async (tx, ctx) => {
    assert.equal(await changeQuota(tx, ctx, 'AI_REQUESTS', 7, 'pre-upgrade'), false)
    const next = await createIssue(tx, ctx, smokeProjects.north, {
      type_id: smokeProjects.bug,
      summary: 'After migration',
    })
    assert.equal(next.key, 'SHOP-43')
  })
  assert.equal((await current(north)).usage.AI_REQUESTS, 7)
})
