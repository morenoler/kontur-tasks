import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { sql } from 'kysely'
import pg from 'pg'
import {
  createDb,
  findInvitationTenant,
  getMembership,
  isDbReady,
  listActiveTenantIds,
  listUserTenants,
  withTenant,
  type Db,
  type Tx,
} from '../../packages/db/src/index.js'
import { readCatalog } from '../../packages/db/src/catalog.js'
import { migrate } from '../../packages/db/src/migrate.js'

function testUrl(key: 'TEST_DATABASE_ADMIN_URL' | 'TEST_DATABASE_URL'): URL {
  const value = process.env[key]
  if (!value) throw new Error('Required test setting is missing: ' + key)
  return new URL(value)
}

// Never modify a shared schema. Even a failed migration affects only this disposable database.
const database = 'kontur_dbtest_' + randomBytes(10).toString('hex')
const initial = testUrl('TEST_DATABASE_ADMIN_URL')
const admin = new pg.Client({ connectionString: initial.href, connectionTimeoutMillis: 5000 })
const app = testUrl('TEST_DATABASE_URL')
initial.pathname = app.pathname = '/' + database
const adminUrl = initial.href
const appUrl = app.href
const db = createDb(appUrl, { max: 1 })
const alpha = randomUUID()
const beta = randomUUID()
const first = randomUUID()
const second = randomUUID()
let created = false
let directory: string | undefined
const catalog = await readCatalog()

before(async () => {
  await admin.connect()
  await admin.query('CREATE DATABASE ' + pg.escapeIdentifier(database))
  created = true
  directory = await mkdtemp(join(tmpdir(), 'kontur-migrations-'))
  const firstMigration = catalog[0]!
  await writeFile(join(directory, firstMigration.name), firstMigration.sql)
  await migrate(adminUrl, appUrl, directory)
  assert.equal(await isDbReady(db), false, 'An outdated schema must fail readiness')

  await db
    .insertInto('tenants')
    .values([
      { id: alpha, name: 'Alpha', slug: 'alpha' },
      { id: beta, name: 'Beta', slug: 'beta' },
    ])
    .execute()
  await db
    .insertInto('users')
    .values([
      { id: first, email: 'first@example.test', name: 'First', password_hash: 'unusable' },
      { id: second, email: 'second@example.test', name: 'Second', password_hash: 'unusable' },
    ])
    .execute()
  for (const [tenant_id, user_id] of [
    [alpha, first],
    [beta, second],
  ] as const) {
    await withTenant(db, tenant_id, (tx) =>
      tx.insertInto('memberships').values({ tenant_id, user_id, role: 'owner' }).execute(),
    )
  }
  const both = await Promise.all([migrate(adminUrl, appUrl), migrate(adminUrl, appUrl)])
  assert.deepEqual(
    both.flat(),
    catalog.slice(1).map((m) => m.name),
  )
})

after(async () => {
  try {
    await db.destroy()
    if (created) await admin.query('DROP DATABASE ' + pg.escapeIdentifier(database))
  } finally {
    await admin.end()
    if (directory) {
      for (const name of await readdir(directory)) await unlink(join(directory, name))
      await rmdir(directory)
    }
  }
})

test('A2-01 Q1-07 clean install, concurrent upgrade with data and idempotent restart', async () => {
  assert.deepEqual(await migrate(adminUrl, appUrl), [])
  assert.equal(await isDbReady(db), true)
  const applied = await db
    .selectFrom('schema_migrations')
    .select(['name', 'checksum'])
    .orderBy('name')
    .execute()
  assert.deepEqual(
    applied,
    catalog.map(({ name, checksum }) => ({ name, checksum })),
  )
  assert.deepEqual(
    (await listUserTenants(db, first)).map((t) => t.id),
    [alpha],
  )
  assert.deepEqual((await listActiveTenantIds(db)).sort(), [alpha, beta].sort())
  const { rows } = await sql<{
    version: number
  }>`SELECT current_setting('server_version_num')::int AS version`.execute(db)
  assert.ok(rows[0]!.version >= 170000)
})

test('Q1-07 migration history, checksums, transactional DDL and required tenant policies', async () => {
  assert.ok(directory)
  await assert.rejects(migrate(adminUrl, appUrl, directory), /history or checksum/)
  for (const m of catalog) await writeFile(join(directory, m.name), m.sql)
  const initialMigration = catalog[0]!
  await writeFile(join(directory, initialMigration.name), initialMigration.sql + '-- invalid\n')
  await assert.rejects(migrate(adminUrl, appUrl, directory), /history or checksum/)
  await writeFile(join(directory, initialMigration.name), initialMigration.sql)
  const invalid = join(directory, '999_test_only.sql')
  await writeFile(invalid, 'CREATE TABLE would_be_visible(id int); SELECT 1/0;')
  await assert.rejects(migrate(adminUrl, appUrl, directory), /22012/)
  await writeFile(invalid, 'CREATE TABLE would_be_visible(tenant_id uuid NOT NULL);')
  await assert.rejects(migrate(adminUrl, appUrl, directory), /Missing tenant isolation/)
  await writeFile(invalid, 'CREATE POLICY unsafe ON public.memberships USING (true);')
  await assert.rejects(migrate(adminUrl, appUrl, directory), /Missing tenant isolation/)
  const { rows } = await sql<{
    id: string | null
  }>`SELECT to_regclass('public.would_be_visible') AS id`.execute(db)
  assert.equal(rows[0]?.id, null)
  assert.equal(await isDbReady(db), true)
  await assert.rejects(db.deleteFrom('schema_migrations').execute(), { code: '42501' })
})

async function snapshot(conn: Db) {
  const pid = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(conn)
  const members = await conn.selectFrom('memberships').select('tenant_id').orderBy('tenant_id').execute()
  return { pid: pid.rows[0]!.pid, tenants: members.map((m) => m.tenant_id) }
}

test('A2-04 AC-A2-02 one physical connection isolates tenants after commit, rollback and error', async () => {
  const empty = await snapshot(db)
  assert.deepEqual(empty.tenants, [])
  const { pid } = empty
  assert.deepEqual(await withTenant(db, alpha, snapshot), { pid, tenants: [alpha] })
  assert.deepEqual(await snapshot(db), empty)
  await assert.rejects(
    withTenant(db, beta, async (tx) => {
      assert.deepEqual(await snapshot(tx), { pid, tenants: [beta] })
      throw new Error('forced rollback')
    }),
    /forced rollback/,
  )
  assert.deepEqual(await snapshot(db), empty)
  await assert.rejects(
    withTenant(db, alpha, (tx) =>
      tx.insertInto('memberships').values({ tenant_id: beta, user_id: first }).execute(),
    ),
    { code: '42501' },
  )
  await assert.rejects(withTenant(db, "invalid' OR true", snapshot), { code: '22P02' })
  assert.deepEqual(await snapshot(db), empty)
  assert.equal(await getMembership(db, alpha, second), null)
  assert.equal((await getMembership(db, beta, second))?.role, 'owner')
})

test('A2-04 application rejects a privileged connection and cannot grant itself access', async () => {
  const unsafe = createDb(adminUrl, { max: 1 })
  try {
    await assert.rejects(snapshot(unsafe), /Unsafe application role/)
  } finally {
    await unsafe.destroy()
  }
  await assert.rejects(sql`SELECT public.secure_tenant_table('public.memberships')`.execute(db), {
    code: '42501',
  })
  await assert.rejects(sql`ALTER TABLE public.memberships DISABLE ROW LEVEL SECURITY`.execute(db), {
    code: '42501',
  })
  const { rows } = await sql<{ rolbypassrls: boolean; rolsuper: boolean }>`
    SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user
  `.execute(db)
  assert.deepEqual(rows, [{ rolbypassrls: false, rolsuper: false }])
})

test('A2-05 preserve calendar dates, UTC instants and 64-bit versions', async () => {
  const { rows } = await sql<{ day: string; instant: Date; version: string }>`
    SELECT date '2026-03-29' AS day, timestamptz '2026-03-29T00:30:00+05:00' AS instant,
           9007199254740993::bigint AS version
  `.execute(db)
  assert.equal(rows[0]?.day, '2026-03-29')
  assert.equal(rows[0]?.instant.toISOString(), '2026-03-28T19:30:00.000Z')
  assert.equal(rows[0]?.version, '9007199254740993')
})

test('B1-01 invitation routing only reveals an active, unexpired tenant', async () => {
  const digest = randomUUID()
  const expired = randomUUID()
  const invitation = {
    tenant_id: alpha,
    email: 'new@example.test',
    roles: ['member'],
    digest,
    invited_by: first,
    expires_at: new Date(Date.now() + 60_000),
  }
  await withTenant(db, alpha, (tx) =>
    tx
      .insertInto('invitations')
      .values([
        invitation,
        { ...invitation, email: 'expired@example.test', digest: expired, expires_at: new Date(0) },
      ])
      .execute(),
  )
  assert.equal(await findInvitationTenant(db, randomUUID()), null)
  assert.equal(await findInvitationTenant(db, expired), null)
  assert.equal(await findInvitationTenant(db, digest), alpha)
  await withTenant(db, alpha, (tx) =>
    tx.updateTable('invitations').set({ revoked_at: new Date() }).where('digest', '=', digest).execute(),
  )
  assert.equal(await findInvitationTenant(db, digest), null)
})

async function enqueue(tx: Tx, tenantId: string, aggregateId: string) {
  const { id } = await tx
    .insertInto('outbox_events')
    .values({
      tenant_id: tenantId,
      aggregate_type: 'test',
      aggregate_id: aggregateId,
      aggregate_version: 1,
      event_type: 'test.changed',
      correlation_id: randomUUID(),
      payload: { v: 1 },
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await tx.insertInto('deliveries').values({ tenant_id: tenantId, consumer: 'test', event_id: id }).execute()
  return id
}

test('A2-03 AC-A2-02 composite foreign keys reject cross-tenant references', async () => {
  const id = await withTenant(db, alpha, (tx) => enqueue(tx, alpha, randomUUID()))
  await assert.rejects(
    withTenant(db, beta, (tx) =>
      tx.insertInto('deliveries').values({ tenant_id: beta, consumer: 'test', event_id: id }).execute(),
    ),
    { code: '23503' },
  )
  await assert.rejects(
    withTenant(db, beta, (tx) =>
      tx.insertInto('processed_events').values({ tenant_id: beta, consumer: 'test', event_id: id }).execute(),
    ),
    { code: '23503' },
  )
  await assert.rejects(
    withTenant(db, beta, (tx) =>
      tx
        .insertInto('invitations')
        .values({
          tenant_id: beta,
          email: 'bad@example.test',
          roles: ['member'],
          digest: randomUUID(),
          invited_by: first,
          expires_at: new Date(),
        })
        .execute(),
    ),
    { code: '23503' },
  )
})

test('A2-07 A2-08 transactional event and delivery, immutable history, local effect deduplication', async () => {
  const aggregate = randomUUID()
  const trace = randomUUID()
  await assert.rejects(
    withTenant(db, alpha, async (tx) => {
      await tx
        .insertInto('audit_log')
        .values({
          tenant_id: alpha,
          action: 'test',
          target_type: 'test',
          outcome: 'SUCCESS',
          trace_id: trace,
        })
        .execute()
      await enqueue(tx, alpha, aggregate)
      throw new Error('transaction rejected')
    }),
    /transaction rejected/,
  )
  const id = await withTenant(db, alpha, async (tx) => {
    assert.equal(
      await tx.selectFrom('audit_log').select('id').where('trace_id', '=', trace).executeTakeFirst(),
      undefined,
    )
    return enqueue(tx, alpha, aggregate)
  })
  const marker = { tenant_id: alpha, consumer: 'test', event_id: id }
  await assert.rejects(
    withTenant(db, alpha, (tx) => tx.insertInto('deliveries').values(marker).execute()),
    { code: '23505' },
  )
  await withTenant(db, alpha, (tx) => tx.insertInto('processed_events').values(marker).execute())
  await assert.rejects(
    withTenant(db, alpha, (tx) => tx.insertInto('processed_events').values(marker).execute()),
    { code: '23505' },
  )
  for (const table of ['audit_log', 'outbox_events', 'processed_events'] as const) {
    await assert.rejects(
      withTenant(db, alpha, (tx) => tx.deleteFrom(table).execute()),
      { code: '42501' },
    )
  }
})

test('B1-01 last owner survives concurrent membership changes and global deactivation', async () => {
  const separate = createDb(appUrl, { max: 2 })
  try {
    const { id } = await separate
      .insertInto('tenants')
      .values({ name: 'Race', slug: 'race' })
      .returning('id')
      .executeTakeFirstOrThrow()
    await withTenant(separate, id, (tx) =>
      tx
        .insertInto('memberships')
        .values([
          { tenant_id: id, user_id: first, role: 'owner' },
          { tenant_id: id, user_id: second, role: 'owner' },
        ])
        .execute(),
    )
    const results = await Promise.allSettled(
      [first, second].map((subject) =>
        withTenant(separate, id, (tx) =>
          tx.updateTable('memberships').set({ state: 'DISABLED' }).where('user_id', '=', subject).execute(),
        ),
      ),
    )
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
    const failure = results.find((r) => r.status === 'rejected')
    assert.equal(failure?.reason.constraint, 'memberships_last_owner')
    const owners = await withTenant(separate, id, (tx) =>
      tx
        .selectFrom('memberships')
        .select('user_id')
        .where('state', '=', 'ACTIVE')
        .where('role', '=', 'owner')
        .execute(),
    )
    assert.equal(owners.length, 1)
    await assert.rejects(
      separate.updateTable('users').set({ state: 'DISABLED' }).where('id', '=', owners[0]!.user_id).execute(),
      { code: '23514', constraint: 'memberships_last_owner' },
    )
    assert.deepEqual((await getMembership(separate, id, owners[0]!.user_id))?.role, 'owner')
  } finally {
    await separate.destroy()
  }
})
