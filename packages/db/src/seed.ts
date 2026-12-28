import { randomBytes } from 'node:crypto'
import { lstat, mkdir, writeFile } from 'node:fs/promises'
import { sql } from 'kysely'
import { isLoopback, type Config } from '../../adapters/src/config.js'
import { hashPassword, validPassword } from '../../domain/src/password.js'
import type { Db, MembershipRole, Tx } from './index.js'

/** Reserved Q2-01 identifiers. The first six values are part of the acceptance fixture. */
export const smoke = {
  north: '00000000-0000-4000-8000-000000000001',
  south: '00000000-0000-4000-8000-000000000002',
  anna: '20000000-0000-4000-8000-000000000001',
  ivan: '20000000-0000-4000-8000-000000000002',
  elena: '20000000-0000-4000-8000-000000000003',
  automation: '20000000-0000-4000-8000-000000000004',
  owner: '20000000-0000-4000-8000-000000000005',
  pavel: '20000000-0000-4000-8000-000000000006',
} as const

const tenants = [
  { id: smoke.north, slug: 'north', name: 'North' },
  { id: smoke.south, slug: 'south', name: 'South' },
]
const accounts = [
  { id: smoke.anna, name: 'Анна', email: 'anna@north.test' },
  { id: smoke.ivan, name: 'Иван', email: 'ivan@north.test' },
  { id: smoke.elena, name: 'Елена', email: 'elena@north.test' },
  { id: smoke.automation, name: 'Автоматизация', email: 'automation@north.test' },
  { id: smoke.owner, name: 'Владелец', email: 'owner@north.test' },
  { id: smoke.pavel, name: 'Павел', email: 'pavel@south.test' },
]
const smokeMembers: { id: string; tenant_id: string; user_id: string; role: MembershipRole }[] = [
  { id: 'd1000000-0000-4000-8000-000000000001', tenant_id: smoke.north, user_id: smoke.owner, role: 'owner' },
  { id: 'd1000000-0000-4000-8000-000000000002', tenant_id: smoke.north, user_id: smoke.anna, role: 'admin' },
  { id: 'd1000000-0000-4000-8000-000000000003', tenant_id: smoke.north, user_id: smoke.ivan, role: 'member' },
  {
    id: 'd1000000-0000-4000-8000-000000000004',
    tenant_id: smoke.north,
    user_id: smoke.elena,
    role: 'member',
  },
  {
    id: 'd1000000-0000-4000-8000-000000000005',
    tenant_id: smoke.north,
    user_id: smoke.automation,
    role: 'member',
  },
  { id: 'd1000000-0000-4000-8000-000000000006', tenant_id: smoke.south, user_id: smoke.owner, role: 'owner' },
  {
    id: 'd1000000-0000-4000-8000-000000000007',
    tenant_id: smoke.south,
    user_id: smoke.pavel,
    role: 'member',
  },
]

export const credentialsFile = '.local/dev-accounts.json'
export const searchCredentialsFile = '.local/search-accounts.json'

// Each fixture owns a distinct set of membership IDs. Checking these under the seed lock
// prevents concurrent smoke and search initializers from sharing the same mutable SHOP project.
const fixtures = {
  smoke: { file: credentialsFile, memberships: smokeMembers },
  search: {
    file: searchCredentialsFile,
    memberships: smokeMembers.map((row) => ({ ...row, id: row.id.replace(/^d1/, 'd2') })),
  },
} as const
type Fixture = keyof typeof fixtures

export async function saveAccounts(file: string, values: { email: string; password: string }[]) {
  await mkdir('.local', { recursive: true, mode: 0o700 })
  if (!(await lstat('.local')).isDirectory()) throw new Error('Expected a local directory')
  // An existing file or symlink aborts the transaction instead of overwriting credentials.
  await writeFile(file, JSON.stringify({ accounts: values }, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  })
}

function localSeedTarget(config: Config, password?: string) {
  const db = new URL(config.DATABASE_URL)
  const hosts = [db.hostname, new URL(config.WEB_ORIGIN).hostname, config.API_HOST]
  if (
    !config.local ||
    !['development', 'test'].includes(config.NODE_ENV) ||
    !hosts.every(isLoopback) ||
    ['host', 'hostaddr', 'service', 'options'].some((key) => db.searchParams.has(key)) ||
    (config.NODE_ENV === 'test' && !db.pathname.endsWith('_test'))
  ) {
    throw new Error('Fixtures require an isolated local database and application')
  }
  if (password !== undefined && (config.NODE_ENV !== 'test' || !validPassword(password))) {
    throw new Error('A shared password is allowed only in tests and must have 12 to 128 characters')
  }
  return { database: decodeURIComponent(db.pathname.slice(1)), user: decodeURIComponent(db.username) }
}

async function scope(tx: Tx, tenantId: string) {
  await sql`SELECT set_config('app.tenant_id', ${tenantId}::uuid::text, true)`.execute(tx)
}

async function alreadySeeded(tx: Tx, fixture: Fixture) {
  const { memberships } = fixtures[fixture]
  const prepared = await tx
    .selectFrom('tenants')
    .select(['id', 'slug'])
    .where(
      'id',
      'in',
      tenants.map((t) => t.id),
    )
    .execute()
  const users = await tx
    .selectFrom('users')
    .select(['id', 'email'])
    .where(
      'id',
      'in',
      accounts.map((a) => a.id),
    )
    .execute()
  const conflict = new Error('Existing records conflict with the ' + fixture + ' fixture')
  if (!prepared.length && !users.length) {
    if (fixture === 'search' && (await tx.selectFrom('tenants').select('id').executeTakeFirst()))
      throw conflict
    return false
  }
  if (!accounts.every((a) => users.some((u) => u.id === a.id && u.email === a.email))) throw conflict
  for (const tenant of tenants) {
    if (!prepared.some((t) => t.id === tenant.id && t.slug === tenant.slug)) throw conflict
    await scope(tx, tenant.id)
    const expected = memberships.filter((m) => m.tenant_id === tenant.id)
    const actual = await tx
      .selectFrom('memberships')
      .select(['id', 'user_id'])
      .where(
        'id',
        'in',
        expected.map((m) => m.id),
      )
      .execute()
    if (!expected.every((m) => actual.some((a) => a.id === m.id && a.user_id === m.user_id))) throw conflict
  }
  // Existing roles, profile edits, account state and password changes belong to the user.
  return true
}

export async function withLocalSeed<T>(
  db: Db,
  config: Config,
  password: string | undefined,
  prepare: (tx: Tx) => Promise<T>,
): Promise<T> {
  const target = localSeedTarget(config, password)
  return db.transaction().execute(async (tx) => {
    const connection = await sql<{ database: string; login: string }>`
      SELECT current_database() AS database, current_user AS login
    `.execute(tx)
    if (connection.rows[0]?.database !== target.database || connection.rows[0].login !== target.user) {
      throw new Error('Seed connection does not match the configured database')
    }
    await sql`SELECT pg_advisory_xact_lock(47001, 1)`.execute(tx)
    return prepare(tx)
  })
}

export async function seedSmoke(
  db: Db,
  config: Config,
  password?: string,
  fixture: Fixture = 'smoke',
): Promise<void> {
  const { file, memberships } = fixtures[fixture]
  await withLocalSeed(db, config, password, async (tx) => {
    if (await alreadySeeded(tx, fixture)) return

    // The smoke fixture may coexist with unrelated local records. Unique constraints reject collisions.
    await tx.insertInto('tenants').values(tenants).execute()
    // В ранних схемах для проверки обновлений служебной колонки ещё нет.
    const serviceActors = await sql<{ ready: boolean }>`select exists(select from pg_catalog.pg_attribute
      where attrelid='public.users'::regclass and attname='rule_service' and not attisdropped) as ready`.execute(
      tx,
    )
    const credentials: { email: string; password: string }[] = []
    for (const account of accounts) {
      const service = account.id === smoke.automation
      if (service && serviceActors.rows[0]!.ready) {
        await sql`insert into public.users(id,name,email,password_hash,rule_service)
          values(${account.id}::uuid,${account.name},${account.email},'!',true)`.execute(tx)
        continue
      }
      const secret = (!service && password) || randomBytes(24).toString('base64url')
      await tx
        .insertInto('users')
        .values({
          ...account,
          password_hash: await hashPassword(secret),
          email_verified_at: service ? null : new Date(),
        })
        .execute()
      if (!service && password === undefined) credentials.push({ email: account.email, password: secret })
    }
    for (const tenant of tenants) {
      await scope(tx, tenant.id)
      await tx
        .insertInto('memberships')
        .values(memberships.filter((m) => m.tenant_id === tenant.id))
        .execute()
    }
    if (credentials.length) await saveAccounts(file, credentials)
  })
}
