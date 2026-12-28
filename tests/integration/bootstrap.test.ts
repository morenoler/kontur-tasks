import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rmdir, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { z } from 'zod'
import { listUserTenants, withTenant } from '../../packages/db/src/index.js'
import { credentialsFile, seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { exampleCredentials, exampleIds } from '../../packages/db/src/sample-workspace.js'
import { createFirstOwner } from '../../packages/domain/src/bootstrap.js'
import { verifyPassword } from '../../packages/domain/src/password.js'
import { promptOwner } from '../../scripts/admin.js'
import { temporaryDatabase } from '../fixtures/database.js'

const secret = () => randomBytes(24).toString('base64url')
const owner = () => ({
  slug: 'teams',
  tenantName: 'Teams',
  name: 'Owner',
  email: 'Owner@company.test',
  password: secret(),
})

test('B1-01 B1-02: first owner creation is atomic and serialized both on a new and an ownerless tenant', async (t) => {
  const { db, close } = await temporaryDatabase()
  t.after(close)
  for (const precreated of [false, true]) {
    const slug = precreated ? 'already-provisioned' : 'new-tenant'
    if (precreated) await db.insertInto('tenants').values({ name: 'Teams', slug }).execute()
    const inputs = [
      { ...owner(), slug, email: `First@${slug}.test` },
      { ...owner(), slug, email: `Second@${slug}.test` },
    ]
    const attempts = await Promise.allSettled(inputs.map((data) => createFirstOwner(db, data)))
    const winner = attempts.find((r) => r.status === 'fulfilled')
    const loser = attempts.find((r) => r.status === 'rejected')
    assert.ok(winner && loser)
    assert.equal(loser.reason.code, 'CONFLICT')
    const { user_id, tenant_id } = winner.value
    const input = inputs[attempts.indexOf(winner)]!
    const row = await db.selectFrom('users').selectAll().where('id', '=', user_id).executeTakeFirstOrThrow()
    assert.equal(row.email, input.email.toLowerCase())
    assert.ok(row.email_verified_at)
    assert.ok(await verifyPassword(input.password, row.password_hash))
    await withTenant(db, tenant_id, async (tx) => {
      const members = await tx.selectFrom('memberships').select(['role', 'user_id']).execute()
      assert.deepEqual(members, [{ role: 'owner', user_id }])
      const audit = await tx.selectFrom('audit_log').selectAll().execute()
      const events = await tx.selectFrom('outbox_events').selectAll().execute()
      assert.equal(audit.length, 1)
      assert.equal(audit[0]!.action, 'owner.bootstrap')
      assert.equal(events.length, 1)
      assert.equal(events[0]!.correlation_id, audit[0]!.trace_id)
      const serialized = JSON.stringify([audit, events])
      for (const value of [input.password, row.email, row.password_hash])
        assert.ok(!serialized.includes(value))
    })
    await assert.rejects(createFirstOwner(db, { ...owner(), slug }), { code: 'CONFLICT' })
  }
  assert.equal((await db.selectFrom('users').select('id').execute()).length, 2)
  assert.equal((await db.selectFrom('tenants').select('id').execute()).length, 2)
})

test('B1-01 B1-02: bootstrap refuses existing identities, disabled tenants and invalid data without side effects', async (t) => {
  const { db, close } = await temporaryDatabase()
  t.after(close)
  const input = owner()
  const first = await createFirstOwner(db, input)
  await assert.rejects(createFirstOwner(db, { ...input, slug: 'collision', password: secret() }), {
    code: 'CONFLICT',
  })
  const created = await db
    .selectFrom('users')
    .select('password_hash')
    .where('id', '=', first.user_id)
    .executeTakeFirstOrThrow()
  assert.ok(await verifyPassword(input.password, created.password_hash))
  await db.insertInto('tenants').values({ name: 'Teams', slug: 'disabled', state: 'DISABLED' }).execute()
  await assert.rejects(createFirstOwner(db, { ...owner(), slug: 'disabled', email: 'other@company.test' }), {
    code: 'CONFLICT',
  })
  for (const fields of [{ name: ' ' }, { email: 'no-at' }, { password: 'short' }, { slug: '../teams' }]) {
    await assert.rejects(createFirstOwner(db, { ...owner(), ...fields }), { code: 'VALIDATION_ERROR' })
  }
  assert.equal((await db.selectFrom('users').select('id').execute()).length, 1)
  assert.equal((await db.selectFrom('tenants').select('id').execute()).length, 2)
})

test(
  'B1-01 B1-02: interactive owner prompt conceals both passwords and CLI rejects piped credentials',
  { timeout: 5000 },
  async () => {
    const values = owner()
    const responses = [
      values.slug,
      values.tenantName,
      values.email,
      values.name,
      values.password,
      values.password,
    ]
    const input = new PassThrough()
    const output = new PassThrough()
    let displayed = ''
    output.on('data', (chunk) => {
      const line = chunk.toString()
      displayed += line
      if (line.endsWith(' > ')) {
        const answer = responses.shift()
        if (answer !== undefined) setImmediate(() => input.write(answer + '\r'))
      }
    })
    const result = await promptOwner(input, output)
    assert.ok(result.password === values.password)
    assert.equal(result.email, values.email)
    assert.ok(!displayed.includes(values.password))
    assert.ok(displayed.includes('Повторите пароль'))
    const piped = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/admin.ts'], {
      input: values.password,
      encoding: 'utf8',
      timeout: 3000,
    })
    assert.equal(piped.status, 1)
    assert.match(piped.stderr, /интерактивном терминале/)
    assert.ok(!(piped.stdout + piped.stderr).includes(values.password))
  },
)

test('Q2-01 A1-01 A1-02 B1-01: smoke accounts and memberships are reproducible without overriding local edits', async (t) => {
  const { db, config, close } = await temporaryDatabase()
  t.after(close)
  const password = secret()
  await Promise.all([seedSmoke(db, config, password), seedSmoke(db, config, password)])
  const users = await db.selectFrom('users').selectAll().execute()
  assert.equal(users.length, 6)
  assert.equal(new Set(users.map((row) => row.password_hash)).size, 6)
  for (const row of users) {
    assert.equal(await verifyPassword(password, row.password_hash), row.id !== smoke.automation)
    const memberships = await listUserTenants(db, row.id)
    if (row.id === smoke.owner) {
      assert.deepEqual(
        memberships.map((tenant) => [tenant.id, tenant.role]),
        [
          [smoke.north, 'owner'],
          [smoke.south, 'owner'],
        ],
      )
    } else {
      assert.equal(memberships.length, 1)
      assert.equal(memberships[0]!.id, row.id === smoke.pavel ? smoke.south : smoke.north)
      assert.equal(memberships[0]!.role, row.id === smoke.anna ? 'admin' : 'member')
    }
  }
  await db.updateTable('users').set({ name: 'Edited profile' }).where('id', '=', smoke.ivan).execute()
  await withTenant(db, smoke.north, (tx) =>
    tx.updateTable('memberships').set({ role: 'member' }).where('user_id', '=', smoke.anna).execute(),
  )
  await seedSmoke(db, config, secret())
  const ivan = await db.selectFrom('users').selectAll().where('id', '=', smoke.ivan).executeTakeFirstOrThrow()
  assert.equal(ivan.name, 'Edited profile')
  assert.ok(await verifyPassword(password, ivan.password_hash))
  assert.equal((await listUserTenants(db, smoke.anna))[0]!.role, 'member')
})

test('Q2-01 Q1-07 B1-01: seed rejects production, remote targets, mismatched connections and occupied data', async (t) => {
  const { db, config, close } = await temporaryDatabase()
  t.after(close)
  for (const override of [
    { NODE_ENV: 'production' as const },
    { NODE_ENV: 'staging' as const },
    { NODE_ENV: 'development' as const },
    { API_HOST: '0.0.0.0' },
    { WEB_ORIGIN: 'https://other.invalid' },
    { DATABASE_URL: 'postgresql://app@other.invalid/kontur_test' },
    { DATABASE_URL: 'postgresql://app@127.0.0.1/other_test' },
    { DATABASE_URL: config.DATABASE_URL + '?host=other.invalid' },
  ]) {
    await assert.rejects(seedSmoke(db, { ...config, ...override }, secret()))
  }
  assert.equal((await db.selectFrom('tenants').select('id').execute()).length, 0)
  const id = randomUUID()
  await db
    .insertInto('users')
    .values({ id, email: 'anna@north.test', name: 'Local', password_hash: 'unchanged' })
    .execute()
  await assert.rejects(seedSmoke(db, config, secret()), { code: '23505' })
  assert.deepEqual(await db.selectFrom('users').select(['id', 'name']).execute(), [{ id, name: 'Local' }])
  assert.equal((await db.selectFrom('tenants').select('id').execute()).length, 0)
  await db.insertInto('tenants').values({ id: smoke.north, name: 'Existing', slug: 'local' }).execute()
  await assert.rejects(seedSmoke(db, config, secret()), /conflict/)
  assert.deepEqual(await db.selectFrom('tenants').select(['id', 'slug']).execute(), [
    { id: smoke.north, slug: 'local' },
  ])
})

test('Q2-01 B1-01 B1-02: local CLI produces unique passwords only in the private file and never overwrites it', async (t) => {
  await checkCredentials(t, 'smoke', credentialsFile, 5)
})

test('Q2-01: local service CLI saves separate logins once and rolls back a file collision', async (t) => {
  const emails = exampleIds('service').people.map((p) => p.email)
  assert.deepEqual(await checkCredentials(t, 'service', exampleCredentials('service'), emails.length), emails)
})

async function checkCredentials(t: TestContext, fixture: string, filename: string, count: number) {
  const dir = await mkdtemp(join(tmpdir(), 'kontur-accounts-'))
  const file = join(dir, filename)
  t.after(async () => {
    if (existsSync(file)) await unlink(file)
    if (existsSync(join(dir, '.local'))) await rmdir(join(dir, '.local'))
    await rmdir(dir)
  })
  const run = (url: string) => {
    const result = spawnSync(
      process.execPath,
      ['--import', import.meta.resolve('tsx'), resolve('scripts/seed.ts'), '--fixture', fixture],
      {
        env: { ...process.env, NODE_ENV: 'development', DATABASE_URL: url },
        encoding: 'utf8',
        cwd: dir,
        timeout: 15000,
      },
    )
    return { status: result.status, log: result.stdout + result.stderr }
  }
  const first = await temporaryDatabase()
  t.after(first.close)
  const initial = run(first.config.DATABASE_URL)
  assert.equal(initial.status, 0, initial.log)
  const raw = await readFile(file, 'utf8')
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)
  const { accounts } = z
    .object({
      accounts: z.array(z.object({ email: z.email(), password: z.string().min(12) })).length(count),
    })
    .parse(JSON.parse(raw))
  assert.equal(new Set(accounts.map((a) => a.password)).size, accounts.length)
  for (const { email, password } of accounts) {
    assert.ok(!initial.log.includes(password) && !initial.log.includes(email))
    const row = await first.db
      .selectFrom('users')
      .select('password_hash')
      .where('email', '=', email)
      .executeTakeFirstOrThrow()
    assert.ok(await verifyPassword(password, row.password_hash))
  }
  assert.equal(run(first.config.DATABASE_URL).status, 0)
  const other = await temporaryDatabase()
  t.after(other.close)
  assert.equal(run(other.config.DATABASE_URL).status, 1)
  assert.ok(raw === (await readFile(file, 'utf8')))
  assert.deepEqual(await other.db.selectFrom('users').select('id').execute(), [])
  assert.deepEqual(await other.db.selectFrom('tenants').select('id').execute(), [])
  return accounts.map((a) => a.email)
}
