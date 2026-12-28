import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isLoopback } from '../../packages/adapters/src/config.js'
import { readCatalog } from '../../packages/db/src/catalog.js'
import { withTenant } from '../../packages/db/src/index.js'
import { asMember as currentMember } from '../../packages/domain/src/context.js'
import { createIssue as issueAfterUpgrade } from '../../packages/domain/src/issues.js'
import { getFeatures } from '../../packages/domain/src/features.js'
import { checkoutFacts } from '../../scripts/checkout.js'
import { temporaryDatabase } from '../fixtures/database.js'
import { eventually, withWorker } from './worker.js'

const baseline = 'f0689e0a2d0c3c093f97c6852e11f49b03f3d206'
const report = 'reports/upgrade.json'
const started_at = new Date().toISOString()
if (process.argv.length !== 3)
  throw new Error('Specify the path to a clean local checkout of ' + baseline + '.')
const previous = resolve(process.argv[2]!)
const current = process.cwd()
const { revision, dirty } = checkoutFacts(current)
assert.ok(revision && !dirty, 'Start with a clean Git checkout of the release.')
assert.deepEqual(
  checkoutFacts(previous),
  { revision: baseline, dirty: false },
  'Expected the trusted 068 checkout.',
)
for (const name of ['TEST_DATABASE_ADMIN_URL', 'TEST_DATABASE_URL']) {
  const url = URL.parse(process.env[name] ?? '')
  if (!url || !isLoopback(url.hostname) || url.search || !url.pathname.endsWith('_test'))
    throw new Error('Local test database required.')
}
await mkdir('reports', { recursive: true })
await writeFile(report, JSON.stringify({ revision, started_at, success: false }) + '\n')

// Execute the original migration, fixtures and commands from the exact earlier
// commit. Its checkout and dependency installation are explicit prerequisites.
function prior<T>(module: string): Promise<T> {
  return import(pathToFileURL(resolve(previous, 'packages', module + '.ts')).href) as Promise<T>
}
const { migrate } = await prior<typeof import('../../packages/db/src/migrate.js')>('db/src/migrate')
const { smoke, seedSmoke } = await prior<typeof import('../../packages/db/src/seed.js')>('db/src/seed')
const { smokeProjects, seedProjects } =
  await prior<typeof import('../../packages/db/src/seed-projects.js')>('db/src/seed-projects')
const { asMember } = await prior<typeof import('../../packages/domain/src/context.js')>('domain/src/context')
const { createIssue } = await prior<typeof import('../../packages/domain/src/issues.js')>('domain/src/issues')
const { updateFeatures } =
  await prior<typeof import('../../packages/domain/src/features.js')>('domain/src/features')

async function rehearse() {
  const env = await temporaryDatabase(false)
  const { config, db } = env
  const person = { tenant_id: smoke.north, user_id: smoke.anna, trace_id: randomUUID() }
  const create = (summary: string) =>
    asMember(db, { ...person, trace_id: randomUUID() }, (tx, ctx) =>
      createIssue(tx, ctx, smokeProjects.north, { type_id: smokeProjects.bug, summary }),
    )
  const journal = (issue: string) =>
    withTenant(db, smoke.north, (tx) =>
      tx.selectFrom('event_journal').select('event_id').where('aggregate_id', '=', issue).execute(),
    )
  const deliveries = (issue: string) =>
    withTenant(db, smoke.north, (tx) =>
      tx
        .selectFrom('deliveries as d')
        .innerJoin('outbox_events as e', 'd.event_id', 'e.id')
        .select(['d.event_id', 'd.state', 'd.attempt', 'e.schema_version'])
        .where('e.aggregate_id', '=', issue)
        .where('d.consumer', '=', 'journal')
        .execute(),
    )
  const profile = () => withTenant(db, smoke.north, (tx) => getFeatures(tx, person))
  try {
    const all = (await readCatalog()).map((m) => m.name)
    const applied = await migrate(
      env.adminUrl,
      config.DATABASE_URL,
      resolve(previous, 'packages/db/migrations'),
    )
    assert.equal(applied.at(-1), '068_service_brands.sql')
    assert.deepEqual(applied, all.slice(0, applied.length))
    await seedSmoke(db, config, randomUUID())
    await seedProjects(db, config)
    await asMember(db, person, (tx, ctx) => updateFeatures(tx, ctx, { profile: 'SCALE' }, 1))
    const before = await profile()
    const first = await create('Processed before migration')
    assert.equal(first.key, 'SHOP-42')
    await withWorker(previous, config, true, async () => {
      await eventually(async () => (await journal(first.id)).length === 1)
    })
    const second = await create('Queued during handover')
    assert.equal(second.key, 'SHOP-43')
    const queued = await deliveries(second.id)
    assert.equal(queued.length, 1)
    const [item] = queued
    assert.ok(item && item.state === 'PENDING' && item.attempt === 0 && item.schema_version === 1)
    const changes = all.slice(applied.length)
    assert.ok(changes.length && changes[0] === '069_discovery.sql')
    await withWorker(current, config, false, async (readiness) => {
      assert.deepEqual(await deliveries(second.id), queued)
      assert.deepEqual(await env.upgrade(), changes)
      assert.deepEqual(await env.upgrade(), [])
      await eventually(async () => readiness.includes(true) && (await journal(second.id)).length === 1)
      assert.deepEqual(readiness, [false, true])
    })
    // A previous process restarted out of order must not claim work against
    // a catalogue it does not understand. There is no bypass of the readiness check.
    const third = await currentMember(db, { ...person, trace_id: randomUUID() }, (tx, ctx) =>
      issueAfterUpgrade(tx, ctx, smokeProjects.north, {
        type_id: smokeProjects.bug,
        summary: 'Created after migration',
      }),
    )
    assert.equal(third.key, 'SHOP-44')
    const fresh = await deliveries(third.id)
    const [latest] = fresh
    assert.ok(latest && latest.state === 'PENDING' && latest.attempt === 0)
    await withWorker(previous, config, false, async (ready) => {
      assert.deepEqual(ready, [false])
      assert.deepEqual(await deliveries(third.id), fresh)
    })
    assert.deepEqual(await deliveries(third.id), fresh)
    await withWorker(current, config, true, async () => {
      await eventually(async () => (await journal(third.id)).length === 1)
    })
    assert.deepEqual(await journal(third.id), [{ event_id: latest.event_id }])
    assert.deepEqual(await deliveries(third.id), [{ ...latest, state: 'SUCCEEDED', attempt: 1 }])
    assert.equal((await journal(first.id)).length, 1)
    assert.deepEqual(await journal(second.id), [{ event_id: item.event_id }])
    assert.deepEqual(await deliveries(second.id), [{ ...item, state: 'SUCCEEDED', attempt: 1 }])
    const after = await profile()
    assert.equal(after.modules.length, new Set(after.modules).size)
    assert.ok(before.modules.every((m) => after.modules.includes(m)))
    const additions = after.modules.filter((m) => !before.modules.includes(m)).sort()
    assert.deepEqual(additions, ['DISCOVERY', 'PORTFOLIO'])
    const policy = await withTenant(db, smoke.north, (tx) =>
      tx.selectFrom('ai_settings').select('enabled').execute(),
    )
    assert.deepEqual(policy, [])
    return {
      base_migrations: applied.length,
      applied: changes,
      replay: 0,
      old_worker_before: true,
      old_worker_after: false,
      new_worker_readiness: [false, true],
      queued_schema: item.schema_version,
      delivery_attempts: 1,
      journaled: 3,
      repeated_effects: 0,
      module_additions: additions,
      provider_enabled: false,
    }
  } finally {
    await env.close()
  }
}

const result = await rehearse()
assert.deepEqual(checkoutFacts(previous), { revision: baseline, dirty: false })
assert.deepEqual(checkoutFacts(current), { revision, dirty: false })
await writeFile(
  report,
  JSON.stringify(
    {
      success: true,
      previous: baseline,
      revision,
      started_at,
      finished_at: new Date().toISOString(),
      ...result,
    },
    null,
    2,
  ) + '\n',
)
console.log(report)
