import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import pg from 'pg'
import { createDb, getMembership, withTenant, type Tx } from '../../packages/db/src/index.js'
import { migrate } from '../../packages/db/src/migrate.js'
import { runCommand, type CommandInput, type Result } from '../../packages/domain/src/commands.js'
import { checkVersion, Problem } from '../../packages/domain/src/errors.js'
import { emitEvent } from '../../packages/domain/src/events.js'

if (!process.env.TEST_DATABASE_ADMIN_URL || !process.env.TEST_DATABASE_URL)
  throw new Error('Test database is required')
const database = 'kontur_commands_' + randomBytes(10).toString('hex')
const initial = new URL(process.env.TEST_DATABASE_ADMIN_URL)
const app = new URL(process.env.TEST_DATABASE_URL)
const admin = new pg.Client({ connectionString: initial.href, connectionTimeoutMillis: 5000 })
initial.pathname = app.pathname = '/' + database
const db = createDb(app.href, { max: 10 })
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

async function addUser() {
  const { id } = await db
    .insertInto('users')
    .values({
      name: 'Owner',
      email: randomUUID() + '@example.test',
      password_hash: 'unusable',
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  return id
}

async function current(input: CommandInput): Promise<CommandInput> {
  const membership = await getMembership(db, input.tenant_id, input.subject_id)
  if (!membership) throw new Problem('NOT_FOUND')
  return { ...input, access_revision: membership.access_revision }
}

async function request(): Promise<CommandInput> {
  const { id } = await db
    .insertInto('tenants')
    .values({ name: 'Initial', slug: randomUUID() })
    .returning('id')
    .executeTakeFirstOrThrow()
  const actor = await addUser()
  await withTenant(db, id, (tx) =>
    tx.insertInto('memberships').values({ tenant_id: id, user_id: actor, role: 'owner' }).execute(),
  )
  return current({
    tenant_id: id,
    subject_id: actor,
    version: 1,
    method: 'PATCH',
    path: '/settings',
    key: randomUUID(),
    body: { name: 'Updated', options: { color: 'blue', order: [1, 2] } },
    access_revision: '',
  })
}

async function authorized<T>(input: CommandInput, fn: (tx: Tx) => Promise<Result<T>>): Promise<Result<T>> {
  const checked = await current(input)
  return withTenant(db, checked.tenant_id, (tx) => runCommand(tx, checked, () => fn(tx)))
}

async function update(tx: Tx, input: CommandInput) {
  const tenant = await tx
    .selectFrom('tenants')
    .select('version')
    .where('id', '=', input.tenant_id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  checkVersion(tenant.version, input.version)
  const version = Number(tenant.version) + 1
  const name = 'Updated'
  await tx.updateTable('tenants').set({ name, version }).where('id', '=', input.tenant_id).execute()
  await emitEvent(tx, {
    tenant_id: input.tenant_id,
    actor_id: input.subject_id,
    aggregate_type: 'tenant',
    aggregate_id: input.tenant_id,
    aggregate_version: version,
    correlation_id: randomUUID(),
    event_type: 'tenant.updated',
  })
  return { status: 200, body: { name, version }, headers: { ETag: '"' + version + '"' } }
}

async function shouldNotRun(): Promise<never> {
  throw new Error('Duplicate command executed')
}

test('A3-03 A3-04 required key and If-Match, exact retries, body and version conflicts', async () => {
  const input = await request()
  await assert.rejects(authorized({ ...input, key: ' ' }, shouldNotRun), { code: 'PRECONDITION_REQUIRED' })
  const noVersion = { ...input, version: undefined }
  await assert.rejects(
    authorized(noVersion, (tx) => update(tx, noVersion)),
    { code: 'PRECONDITION_REQUIRED' },
  )
  const saved = await authorized(input, (tx) => update(tx, input))
  assert.deepEqual(saved, { status: 200, body: { name: 'Updated', version: 2 }, headers: { ETag: '"2"' } })
  const reordered = { options: { order: [1, 2], color: 'blue' }, name: 'Updated' }
  assert.deepEqual(await authorized({ ...input, body: reordered }, shouldNotRun), saved)
  const mismatches = [
    { ...input, version: 2 },
    noVersion,
    { ...input, body: { ...reordered, options: { order: [2, 1], color: 'blue' } } },
    { ...input, body: { ...reordered, optional: null } },
  ]
  for (const other of mismatches) {
    await assert.rejects(authorized(other, shouldNotRun), { code: 'KEY_REUSED', status: 409 })
  }
})

test('A3-04 simultaneous duplicate waits for a single transaction and one outbox event', async () => {
  const input = await request()
  let calls = 0
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      authorized(input, async (tx) => {
        calls++
        await wait(25)
        return update(tx, input)
      }),
    ),
  )
  assert.equal(calls, 1)
  for (const result of results) assert.deepEqual(result, results[0])
  await withTenant(db, input.tenant_id, async (tx) => {
    for (const table of ['idempotency_records', 'outbox_events', 'deliveries'] as const) {
      assert.equal((await tx.selectFrom(table).select('id').execute()).length, 1)
    }
  })
})

test('A3-03 A3-04 two different keys on one version, winning retry precedes the version check', async () => {
  const input = await request()
  const commands = [input, { ...input, key: randomUUID() }]
  const both = await Promise.allSettled(
    commands.map((command) => authorized(command, (tx) => update(tx, command))),
  )
  const winner = both.findIndex((result) => result.status === 'fulfilled')
  assert.equal(both.filter((result) => result.status === 'fulfilled').length, 1)
  const rejected = both.find((result) => result.status === 'rejected')
  assert.equal(rejected?.reason.code, 'STALE_VERSION')
  assert.equal(rejected?.reason.status, 412)
  assert.equal((await authorized(commands[winner]!, shouldNotRun)).status, 200)
  const rows = await withTenant(db, input.tenant_id, (tx) =>
    tx.selectFrom('outbox_events').selectAll().execute(),
  )
  assert.equal(rows.length, 1)
})

test('A3-04 access changes invalidate replies, including a deactivated user', async () => {
  const input = await request()
  const other = await addUser()
  await withTenant(db, input.tenant_id, (tx) =>
    tx
      .insertInto('memberships')
      .values({ tenant_id: input.tenant_id, user_id: other, role: 'owner' })
      .execute(),
  )
  const prior = await current(input)
  await authorized(prior, async () => ({ status: 201, body: { private_info: true } }))
  await withTenant(db, input.tenant_id, (tx) =>
    tx.updateTable('memberships').set({ role: 'member' }).where('user_id', '=', input.subject_id).execute(),
  )
  await assert.rejects(authorized(input, shouldNotRun), { code: 'CONFLICT' })
  await assert.rejects(
    withTenant(db, input.tenant_id, (tx) => runCommand(tx, prior, shouldNotRun)),
    { code: 'CONFLICT' },
  )
  await withTenant(db, input.tenant_id, (tx) =>
    tx
      .updateTable('memberships')
      .set({ state: 'DISABLED' })
      .where('user_id', '=', input.subject_id)
      .execute(),
  )
  await assert.rejects(authorized(input, shouldNotRun), { code: 'NOT_FOUND' })
})

test('A3-04 own access change stores the new revision, concurrent unrelated revision rolls the command back', async () => {
  const input = await request()
  const other = await addUser()
  const result = await authorized(input, async (tx) => {
    await tx.insertInto('memberships').values({ tenant_id: input.tenant_id, user_id: other }).execute()
    return { status: 201, body: { id: other }, headers: { Location: '/members/' + other } }
  })
  const changed = await current(input)
  assert.notEqual(changed.access_revision, input.access_revision)
  assert.deepEqual(await authorized(changed, shouldNotRun), result)
  await assert.rejects(
    withTenant(db, input.tenant_id, (tx) => runCommand(tx, input, shouldNotRun)),
    { code: 'CONFLICT' },
  )

  const next = { ...changed, key: randomUUID() }
  await assert.rejects(
    authorized(next, async () => {
      await withTenant(db, input.tenant_id, (tx) =>
        tx.updateTable('memberships').set({ state: 'DISABLED' }).where('user_id', '=', other).execute(),
      )
      return { status: 200, body: { private_info: true } }
    }),
    { code: 'CONFLICT' },
  )
  const count = await withTenant(db, input.tenant_id, (tx) =>
    tx.selectFrom('idempotency_records').select('id').where('key', '=', next.key).execute(),
  )
  assert.equal(count.length, 0)
})

test('A3-04 24-hour expiry, null versus absent body, response headers, in-progress conflict', async () => {
  const input = await request()
  const empty = { status: 204 }
  await authorized(input, async () => empty)
  assert.deepEqual(await authorized(input, shouldNotRun), empty)
  const record = await withTenant(db, input.tenant_id, (tx) =>
    tx.selectFrom('idempotency_records').selectAll().executeTakeFirstOrThrow(),
  )
  assert.ok(Math.abs(record.expires_at.getTime() - record.updated_at.getTime() - 86_400_000) < 20)
  await withTenant(db, input.tenant_id, (tx) =>
    tx
      .updateTable('idempotency_records')
      .set({ expires_at: new Date(0) })
      .where('id', '=', record.id)
      .execute(),
  )
  const later = { ...input, body: { different: true } }
  const response = { status: 202, body: null, headers: { Location: '/jobs/42' } }
  let calls = 0
  const responses = await Promise.all(
    [0, 1].map(() =>
      authorized(later, async () => {
        calls++
        return response
      }),
    ),
  )
  assert.equal(calls, 1)
  assert.deepEqual(responses, [response, response])
  await withTenant(db, input.tenant_id, (tx) =>
    tx
      .updateTable('idempotency_records')
      .set({ response_status: null })
      .where('id', '=', record.id)
      .execute(),
  )
  await assert.rejects(authorized(later, shouldNotRun), { code: 'IN_PROGRESS', status: 409, retry: 1 })
})

test('A3-04 separate tenant, subject, method and path, rollback frees the key', async () => {
  const input = await request()
  const another = await request()
  const second = await addUser()
  await withTenant(db, input.tenant_id, (tx) =>
    tx.insertInto('memberships').values({ tenant_id: input.tenant_id, user_id: second }).execute(),
  )
  await assert.rejects(
    authorized(input, async (tx) => {
      await update(tx, input)
      throw new Error('forced rollback')
    }),
    /forced rollback/,
  )
  const variants = [
    input,
    { ...another, key: input.key },
    { ...input, subject_id: second },
    { ...input, method: 'PUT' },
    { ...input, path: '/profile' },
  ]
  for (const [index, command] of variants.entries()) {
    const response = { status: 200, body: { index } }
    assert.deepEqual(await authorized(command, async () => response), response)
    assert.deepEqual(await authorized(command, shouldNotRun), response)
  }
  const events = await withTenant(db, input.tenant_id, (tx) =>
    tx.selectFrom('outbox_events').selectAll().execute(),
  )
  assert.deepEqual(events, [])
})
