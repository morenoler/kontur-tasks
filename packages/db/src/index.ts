import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely'
import pg from 'pg'
import { isPrefix, readCatalog, type Entry } from './catalog.js'
import { initConnection } from './role.js'
import type { BaseSchema, MembershipRole } from './schema.js'

export type { MembershipRole } from './schema.js'

// Feature packages can extend this interface via TypeScript module augmentation.
export interface DB extends BaseSchema {}
export type Db = Kysely<DB>
export type Tx = Transaction<DB>

export function createDb(url: string, options: { max?: number } = {}): Db {
  const types = new pg.TypeOverrides()
  // Calendar dates are timezone-free values. Do not silently turn one into midnight local time.
  types.setTypeParser(pg.types.builtins.DATE, (value) => value)
  const pool = new pg.Pool({
    connectionString: url,
    max: options.max ?? 10,
    connectionTimeoutMillis: 5000,
    types,
    onConnect: initConnection,
  })
  // pg evicts the disconnected idle client. The next readiness probe tries a new connection.
  pool.on('error', () => process.emitWarning('Idle database connection lost', 'DatabaseWarning'))
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) })
}

export function withTenant<T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (tx) => {
    await sql`SELECT set_config('app.tenant_id', ${tenantId}::uuid::text, true)`.execute(tx)
    return fn(tx)
  })
}

export type ActiveMembership = {
  id: string
  tenant_id: string
  user_id: string
  role: MembershipRole
  state: 'ACTIVE'
  version: string
  access_revision: string
}

// Bootstrap helpers accept only authenticated subjects (or a digest of a secret invitation).
export async function getMembership(
  db: Db,
  tenantId: string,
  userId: string,
): Promise<ActiveMembership | null> {
  const result = await sql<ActiveMembership>`
    SELECT * FROM public.active_memberships(${userId}::uuid)
    WHERE tenant_id = ${tenantId}::uuid
  `.execute(db)
  return result.rows[0] ?? null
}

export type UserTenant = {
  id: string
  slug: string
  name: string
  timezone: string
  role: MembershipRole
  access_revision: string
}

export async function listUserTenants(db: Db, userId: string): Promise<UserTenant[]> {
  const result = await sql<UserTenant>`
    SELECT t.id, t.slug, t.name, t.timezone, m.role, m.access_revision
    FROM public.active_memberships(${userId}::uuid) m JOIN public.tenants t ON t.id = m.tenant_id
    ORDER BY t.name, t.id
  `.execute(db)
  return result.rows
}

export async function listActiveTenantIds(db: Db): Promise<string[]> {
  const tenants = await db
    .selectFrom('tenants')
    .select('id')
    .where('state', '=', 'ACTIVE')
    .orderBy('id')
    .execute()
  return tenants.map((t) => t.id)
}

export async function findInvitationTenant(db: Db, digest: string): Promise<string | null> {
  const result = await sql<{ id: string | null }>`
    SELECT public.invitation_tenant(${digest}) AS id
  `.execute(db)
  return result.rows[0]?.id ?? null
}

let expected: Entry[] | undefined

export async function isDbReady(db: Db): Promise<boolean> {
  try {
    expected ??= await readCatalog()
    const applied = await db
      .selectFrom('schema_migrations')
      .select(['name', 'checksum'])
      .orderBy('name')
      .execute()
    return applied.length === expected.length && isPrefix(applied, expected)
  } catch {
    return false
  }
}
