import {
  Kysely,
  PostgresDialect,
  sql,
  type Transaction,
  type PostgresPoolClient,
  type PostgresCursor,
  type PostgresQueryResult,
} from 'kysely'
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
  // A socket may fail between checkout and the first query. pg emits 'error'
  // on the leased client in addition to rejecting its active query.
  const seen = new WeakSet<Error>()
  const connectionLost = (error: Error) => {
    if (seen.has(error)) return
    seen.add(error)
    process.emitWarning('Database connection lost', 'DatabaseWarning')
  }
  const pool = new pg.Pool({
    connectionString: url,
    max: options.max ?? 10,
    connectionTimeoutMillis: 5000,
    types,
    onConnect: async (client) => {
      client.on('error', connectionLost)
      await initConnection(client)
    },
  })
  // pg evicts the disconnected idle client. The next readiness probe tries a new connection.
  pool.on('error', connectionLost)
  // A FATAL PostgreSQL error can reach a query just before the socket closes.
  // Never hand the poisoned lease to the next request, even in that brief window.
  const dialect = new PostgresDialect({
    pool: {
      end: () => pool.end(),
      async connect() {
        const client = await pool.connect()
        let failed = false
        const underlying: PostgresPoolClient = client
        function query<R>(statement: string, params: readonly unknown[]): Promise<PostgresQueryResult<R>>
        function query<R>(cursor: PostgresCursor<R>): PostgresCursor<R>
        function query<R>(statement: string | PostgresCursor<R>, params: readonly unknown[] = []) {
          if (typeof statement !== 'string') return underlying.query(statement)
          const pending = underlying.query<R>(statement, params)
          return pending.catch((error: Error & { severity?: string; code?: string }) => {
            if (
              error.severity === 'FATAL' ||
              error.severity === 'PANIC' ||
              /^(08|57P0|ECONN|EPIPE|ETIMEDOUT)/.test(error.code ?? '') ||
              /connection terminated/i.test(error.message)
            )
              failed = true
            throw error
          })
        }
        return { query, release: (destroy?: boolean) => client.release(destroy || failed) }
      },
    },
  })
  return new Kysely<DB>({ dialect })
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
  membership_id: string
  membership_version: string
  id: string
  slug: string
  name: string
  timezone: string
  role: MembershipRole
  access_revision: string
}

export async function listUserTenants(db: Db, userId: string): Promise<UserTenant[]> {
  const result = await sql<UserTenant>`
    SELECT t.id, t.slug, t.name, t.timezone, m.role, m.access_revision, m.id AS membership_id, m.version AS membership_version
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
