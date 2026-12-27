import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import pg from 'pg'
import { DeliveryError, drainOnce, type DeliveryHandler } from '../../apps/worker/src/delivery.js'
import { createDb, withTenant } from '../../packages/db/src/index.js'
import { migrate } from '../../packages/db/src/migrate.js'
import {
  emitEvent,
  projectJournal,
  resolveDelivery,
  type EventInput,
} from '../../packages/domain/src/events.js'

if (!process.env.TEST_DATABASE_ADMIN_URL || !process.env.TEST_DATABASE_URL)
  throw new Error('Test database is required')
const database = 'kontur_events_' + randomBytes(10).toString('hex')
const initial = new URL(process.env.TEST_DATABASE_ADMIN_URL)
const app = new URL(process.env.TEST_DATABASE_URL)
const admin = new pg.Client({ connectionString: initial.href, connectionTimeoutMillis: 5000 })
initial.pathname = app.pathname = '/' + database
const db = createDb(app.href, { max: 8 })
let created = false

before(async () => {
  await admin.connect()
  await admin.query('CREATE DATABASE ' + pg.escapeIdentifier(database))
  created = true
  await migrate(initial.href, app.href)
})

after(async () => {
  try {
    await db.destroy()
    if (created) await admin.query('DROP DATABASE ' + pg.escapeIdentifier(database))
  } finally {
    await admin.end()
  }
})

async function tenant() {
  const { id } = await db
    .insertInto('tenants')
    .values({ name: 'Queue', slug: randomUUID() })
    .returning('id')
    .executeTakeFirstOrThrow()
  return id
}

async function member(tenantId: string, role: 'member' | 'owner') {
  const { id } = await db
    .insertInto('users')
    .values({
      name: 'Operator',
      email: randomUUID() + '@example.test',
      password_hash: 'unusable',
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await withTenant(db, tenantId, (tx) =>
    tx.insertInto('memberships').values({ tenant_id: tenantId, user_id: id, role }).execute(),
  )
  return { tenant_id: tenantId, user_id: id, trace_id: randomUUID() }
}

function event(tenantId: string): EventInput {
  return {
    tenant_id: tenantId,
    actor_id: null,
    aggregate_type: 'issue',
    aggregate_id: randomUUID(),
    aggregate_version: 1,
    event_type: 'issue.changed',
    correlation_id: randomUUID(),
    payload: { private_detail: 'never in a public projection' },
  }
}

function enqueue(tenantId: string, consumer: string): Promise<string> {
  return withTenant(db, tenantId, (tx) => emitEvent(tx, event(tenantId), [consumer]))
}

function read(tenantId: string, eventId: string) {
  return withTenant(db, tenantId, (tx) =>
    tx.selectFrom('deliveries').selectAll().where('event_id', '=', eventId).executeTakeFirstOrThrow(),
  )
}

function journal(tenantId: string) {
  return withTenant(db, tenantId, (tx) =>
    tx.selectFrom('event_journal').selectAll().orderBy('position').execute(),
  )
}

function markers(tenantId: string) {
  return withTenant(db, tenantId, (tx) => tx.selectFrom('processed_events').selectAll().execute())
}

function due(tenantId: string, eventId: string) {
  return withTenant(db, tenantId, (tx) =>
    tx
      .updateTable('deliveries')
      .set({ next_at: new Date(0) })
      .where('event_id', '=', eventId)
      .execute(),
  )
}

function gate() {
  let open!: () => void
  const ready = new Promise<void>((resolve) => {
    open = resolve
  })
  return { ready, open }
}

async function eventually(predicate: () => Promise<boolean>) {
  const timeout = Date.now() + 4000
  while (Date.now() < timeout) {
    if (await predicate()) return
    await wait(20)
  }
  assert.fail('Timed out waiting for lease change')
}

test('A2-07 AC-A2-01 rollback of command, history, outbox and deliveries', async () => {
  const tenantId = await tenant()
  await assert.rejects(
    withTenant(db, tenantId, async (tx) => {
      await tx.updateTable('tenants').set({ name: 'Rejected' }).where('id', '=', tenantId).execute()
      await tx
        .insertInto('audit_log')
        .values({
          tenant_id: tenantId,
          action: 'test',
          target_type: 'issue',
          outcome: 'SUCCESS',
          trace_id: randomUUID(),
        })
        .execute()
      await emitEvent(tx, event(tenantId))
      throw new Error('rollback')
    }),
    /rollback/,
  )
  await withTenant(db, tenantId, async (tx) => {
    const row = await tx
      .selectFrom('tenants')
      .select('name')
      .where('id', '=', tenantId)
      .executeTakeFirstOrThrow()
    assert.equal(row.name, 'Queue')
    for (const table of [
      'audit_log',
      'outbox_events',
      'deliveries',
      'processed_events',
      'event_journal',
    ] as const) {
      assert.deepEqual(await tx.selectFrom(table).select('id').execute(), [])
    }
  })
  assert.equal(await drainOnce(db, { tenantId }), 0)
})

test(
  'A2-07 A2-08 AC-A2-01 stale owner rolls back and the second worker commits exactly one local effect',
  { timeout: 12_000 },
  async () => {
    const tenantId = await tenant()
    const eventId = await enqueue(tenantId, 'test')
    const started = gate()
    const resume = gate()
    const attempts: number[] = []
    const handler: DeliveryHandler = {
      kind: 'local',
      async run(tx, ctx) {
        attempts.push(ctx.attempt)
        await projectJournal(tx, ctx.event)
        if (ctx.attempt === 1) {
          started.open()
          await resume.ready
        }
      },
    }
    const options = { tenantId, handlers: { test: handler }, maxPerTenant: 1 }
    const first = drainOnce(db, options)
    let second: Promise<number> | undefined
    try {
      await Promise.race([started.ready, first.then(() => assert.fail('First worker stopped early'))])
      assert.equal(await drainOnce(db, options), 0)
      assert.deepEqual(await journal(tenantId), [])
      assert.deepEqual(await markers(tenantId), [])
      await withTenant(db, tenantId, (tx) =>
        tx
          .updateTable('deliveries')
          .set({ lease_until: new Date(0) })
          .where('event_id', '=', eventId)
          .execute(),
      )
      second = drainOnce(db, options)
      await eventually(async () => (await read(tenantId, eventId)).attempt === 2)
    } finally {
      resume.open()
      await Promise.all([first, second])
    }
    assert.deepEqual(attempts, [1, 2])
    assert.equal((await read(tenantId, eventId)).state, 'SUCCEEDED')
    assert.deepEqual(
      (await markers(tenantId)).map((row) => row.event_id),
      [eventId],
    )
    assert.deepEqual(
      (await journal(tenantId)).map((row) => row.event_id),
      [eventId],
    )
    assert.equal(await drainOnce(db, options), 0)
  },
)

test(
  'A2-07 SKIP LOCKED allows another aggregate without skipping a version or event sequence',
  { timeout: 10_000 },
  async () => {
    const tenantId = await tenant()
    const issue = event(tenantId)
    const [next, middle, first, independent] = await withTenant(
      db,
      tenantId,
      async (tx) =>
        [
          await emitEvent(tx, { ...issue, aggregate_version: '2' }),
          await emitEvent(tx, { ...issue, event_seq: 2 }),
          await emitEvent(tx, issue, ['journal', 'journal']),
          await emitEvent(tx, event(tenantId)),
        ] as const,
    )
    await withTenant(db, tenantId, async (tx) => {
      await tx
        .selectFrom('deliveries')
        .select('id')
        .where('event_id', '=', first)
        .forUpdate()
        .executeTakeFirstOrThrow()
      assert.equal(await drainOnce(db, { tenantId }), 1)
      assert.deepEqual(
        (await journal(tenantId)).map((e) => e.event_id),
        [independent],
      )
    })
    assert.equal(await drainOnce(db, { tenantId }), 3)
    const projection = await journal(tenantId)
    assert.deepEqual(
      projection.map((e) => e.event_id),
      [independent, first, middle, next],
    )
    assert.deepEqual(
      projection.map((e) => e.position),
      ['1', '2', '3', '4'],
    )
    assert.deepEqual(
      projection.map((e) => e.aggregate_version),
      ['1', '1', '1', '2'],
    )
    assert.equal(
      projection.some((row) => 'payload' in row || 'actor_id' in row),
      false,
    )
  },
)

test('A2-07 committed 60-second lease renews during long external work', { timeout: 10_000 }, async () => {
  const tenantId = await tenant()
  const eventId = await enqueue(tenantId, 'remote')
  let extended = false
  let duration = 0
  const consumer: DeliveryHandler = {
    kind: 'external',
    deduplicates: true,
    async run(ctx) {
      const current = await read(tenantId, eventId)
      assert.equal(current.state, 'PROCESSING')
      assert.equal(current.id, ctx.deliveryId)
      duration = current.lease_until!.getTime() - current.updated_at.getTime()
      await eventually(async () => {
        const newer = await read(tenantId, eventId)
        return newer.lease_token === current.lease_token && newer.lease_until! > current.lease_until!
      })
      extended = !ctx.signal.aborted
    },
  }
  await drainOnce(db, { tenantId, handlers: { remote: consumer }, heartbeatMs: 40 })
  assert.equal(extended, true)
  assert.ok(Math.abs(duration - 60_000) < 20)
  const final = await read(tenantId, eventId)
  assert.equal(final.state, 'SUCCEEDED')
  assert.equal(final.lease_token, null)
  assert.equal(final.lease_until, null)
})

test('A2-08 network, HTTP 429 and 5xx backoff, exhaustion, restricted CLI retry and audit', async () => {
  const tenantId = await tenant()
  const owner = await member(tenantId, 'owner')
  const ordinary = await member(tenantId, 'member')
  const eventId = await enqueue(tenantId, 'webhook')
  const initial = await read(tenantId, eventId)
  const sent: string[] = []
  const consumer: DeliveryHandler = {
    kind: 'external',
    deduplicates: true,
    async run(ctx) {
      sent.push(ctx.deliveryId)
      if (sent.length === 1) throw new Error('redacted network detail')
      return { status: sent.length === 2 ? 429 : sent.length <= 6 ? 503 : 204 }
    },
  }
  const options = { tenantId, handlers: { webhook: consumer } }
  assert.equal(await drainOnce(db, { tenantId }), 0, 'Unregistered consumers remain pending')
  for (const delay of [1, 5, 30, 120, 600]) {
    assert.equal(await drainOnce(db, options), 1)
    const row = await read(tenantId, eventId)
    assert.equal(row.state, 'PENDING')
    assert.equal(row.attempt, sent.length)
    assert.equal(
      row.error_code,
      sent.length === 1 ? 'NETWORK_ERROR' : sent.length === 2 ? 'HTTP_429' : 'HTTP_503',
    )
    const actual = row.next_at.getTime() - row.updated_at.getTime()
    assert.ok(actual >= delay * 900 - 10 && actual <= delay * 1100 + 10)
    await due(tenantId, eventId)
  }
  assert.equal(await drainOnce(db, options), 1)
  assert.equal((await read(tenantId, eventId)).state, 'FAILED')
  assert.equal(await drainOnce(db, options), 0)
  await assert.rejects(resolveDelivery(db, ordinary, initial.id), { code: 'FORBIDDEN' })
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', 'scripts/retry-delivery.ts', tenantId, initial.id, owner.user_id],
    { env: { ...process.env, DATABASE_URL: app.href } },
  )
  const result = JSON.parse(stdout)
  assert.equal(result.delivery_id, initial.id)
  assert.equal(result.state, 'PENDING')
  await assert.rejects(resolveDelivery(db, owner, initial.id), { code: 'CONFLICT' })
  const audit = await withTenant(db, tenantId, (tx) => tx.selectFrom('audit_log').selectAll().execute())
  assert.equal(audit.length, 1)
  assert.equal(audit[0]?.trace_id, result.trace_id)
  assert.equal(audit[0]?.action, 'delivery.retry')
  assert.equal(audit[0]?.actor_id, owner.user_id)
  assert.equal(await drainOnce(db, options), 1)
  assert.equal((await read(tenantId, eventId)).state, 'SUCCEEDED')
  assert.equal((await markers(tenantId)).length, 1)
  assert.deepEqual(sent, Array(7).fill(initial.id))
})

test('A2-08 local validation failures are permanent and roll back the effect and marker', async () => {
  const tenantId = await tenant()
  const eventId = await enqueue(tenantId, 'validation')
  const handler: DeliveryHandler = {
    kind: 'local',
    async run(tx, ctx) {
      await projectJournal(tx, ctx.event)
      throw new DeliveryError('VALIDATION_ERROR')
    },
  }
  const options = { tenantId, handlers: { validation: handler } }
  assert.equal(await drainOnce(db, options), 1)
  const row = await read(tenantId, eventId)
  assert.equal(row.state, 'FAILED')
  assert.equal(row.attempt, 1)
  assert.equal(row.error_code, 'VALIDATION_ERROR')
  assert.equal(await drainOnce(db, options), 0)
  assert.deepEqual(await journal(tenantId), [])
  assert.deepEqual(await markers(tenantId), [])
})

test('A2-08 uncertain non-deduplicating external outcome blocks replay until reconciliation', async () => {
  const tenantId = await tenant()
  const owner = await member(tenantId, 'owner')
  const eventId = await enqueue(tenantId, 'remote')
  let calls = 0
  const consumer: DeliveryHandler = {
    kind: 'external',
    deduplicates: false,
    async run() {
      if (++calls === 1) throw new Error('timeout after sending')
      return { status: 201 }
    },
  }
  const options = { tenantId, handlers: { remote: consumer } }
  assert.equal(await drainOnce(db, options), 1)
  const row = await read(tenantId, eventId)
  assert.equal(row.state, 'UNKNOWN')
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', 'scripts/retry-delivery.ts', tenantId, row.id, owner.user_id, 'status'],
    { env: { ...process.env, DATABASE_URL: app.href } },
  )
  assert.equal(JSON.parse(stdout).requires_reconciliation, true)
  assert.equal(await drainOnce(db, options), 0)
  await assert.rejects(resolveDelivery(db, owner, row.id), { code: 'CONFLICT' })
  assert.equal(calls, 1)
  assert.equal(await resolveDelivery(db, owner, row.id, 'confirmed-not-delivered'), 'PENDING')
  assert.equal(await drainOnce(db, options), 1)
  assert.equal((await read(tenantId, eventId)).state, 'SUCCEEDED')
  assert.equal(calls, 2)

  const crashed = await enqueue(tenantId, 'remote')
  await withTenant(db, tenantId, (tx) =>
    tx
      .updateTable('deliveries')
      .set({ state: 'PROCESSING', attempt: 1, lease_until: new Date(0), lease_token: randomUUID() })
      .where('event_id', '=', crashed)
      .execute(),
  )
  assert.equal(await drainOnce(db, options), 1)
  const result = await read(tenantId, crashed)
  assert.equal(result.state, 'UNKNOWN')
  assert.equal(result.error_code, 'LEASE_EXPIRED_UNCERTAIN')
  assert.equal(await resolveDelivery(db, owner, result.id, 'confirmed-delivered'), 'SUCCEEDED')
  assert.equal(await drainOnce(db, options), 0)
  assert.equal(calls, 2)
  assert.equal((await markers(tenantId)).length, 2)
  const logs = await withTenant(db, tenantId, (tx) =>
    tx.selectFrom('audit_log').select('changes').where('action', '=', 'delivery.reconciled').execute(),
  )
  assert.deepEqual(logs.map((row) => row.changes.resolution).sort(), [
    'confirmed-delivered',
    'confirmed-not-delivered',
  ])
})

test('A2-04 A2-08 one failed consumer cannot block a different consumer or tenant', async () => {
  const alpha = await tenant()
  const beta = await tenant()
  const first = event(alpha)
  await withTenant(db, alpha, async (tx) => {
    await emitEvent(tx, first, ['journal', 'external'])
    await emitEvent(tx, { ...first, aggregate_version: '2' }, ['journal', 'external'])
  })
  await withTenant(db, beta, (tx) => emitEvent(tx, { ...first, tenant_id: beta }))
  const handler: DeliveryHandler = {
    kind: 'external',
    deduplicates: true,
    async run() {
      return { status: 422 }
    },
  }
  assert.equal(await drainOnce(db, { tenantId: alpha, handlers: { external: handler } }), 3)
  assert.deepEqual(
    (await journal(alpha)).map((row) => row.aggregate_version),
    ['1', '2'],
  )
  const external = await withTenant(db, alpha, (tx) =>
    tx.selectFrom('deliveries').select('state').where('consumer', '=', 'external').execute(),
  )
  assert.deepEqual(external.map((row) => row.state).sort(), ['FAILED', 'PENDING'])
  assert.deepEqual(await journal(beta), [])
  await db.updateTable('tenants').set({ state: 'DISABLED' }).where('id', '=', beta).execute()
  assert.equal(await drainOnce(db, { tenantId: beta }), 0)
  await db.updateTable('tenants').set({ state: 'ACTIVE' }).where('id', '=', beta).execute()
  assert.equal(await drainOnce(db, { tenantId: beta }), 1)
  assert.equal((await journal(beta)).length, 1)
})
