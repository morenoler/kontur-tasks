import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { isPrefix, readCatalog, type Entry } from './catalog.js'
import { assertApplicationRole } from './role.js'

function appCredentials(adminUrl: string, appUrl: string) {
  try {
    const owner = new URL(adminUrl)
    const app = new URL(appUrl)
    const role = decodeURIComponent(app.username)
    const password = decodeURIComponent(app.password)
    if (![app, owner].every((u) => ['postgres:', 'postgresql:'].includes(u.protocol))) throw new Error()
    if (owner.pathname !== app.pathname || !app.pathname.slice(1)) throw new Error()
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(role) || role === decodeURIComponent(owner.username)) throw new Error()
    if (!password || password.includes('\0')) throw new Error()
    return { role, password }
  } catch {
    // Invalid URL exceptions contain their input and must not reach logs.
    throw new Error('Specify distinct owner and application PostgreSQL URLs for the same database.')
  }
}

async function ensureLogin(client: pg.Client, role: string, password: string) {
  await client.query("SELECT set_config('kontur.migration_role', $1, true)", [role])
  const existing = await client.query('SELECT FROM pg_roles WHERE rolname = $1', [role])
  if (existing.rowCount) return
  // Passing a secret as a parameter keeps it out of the migration SQL and command output.
  await client.query("SELECT set_config('kontur.migration_password', $1, true)", [password])
  await client.query(`
    DO $login$
    BEGIN
      EXECUTE format('CREATE ROLE %I NOINHERIT LOGIN PASSWORD %L',
        current_setting('kontur.migration_role'), current_setting('kontur.migration_password'));
    EXCEPTION WHEN duplicate_object OR unique_violation THEN
      -- Concurrent initialisation in a second database of this cluster.
      NULL;
    END $login$
  `)
  await client.query("SELECT set_config('kontur.migration_password', '', true)")
}

// Refuse to commit a tenant table that lacks the forced policy for this role.
async function assertIsolation(client: pg.Client, role: string) {
  const { rows } = await client.query<{ relname: string }>(
    `
    SELECT c.relname
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')
      AND a.attname = 'tenant_id' AND NOT a.attisdropped
      AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity
        OR NOT a.attnotnull OR a.atttypid <> 'uuid'::regtype
        OR EXISTS (
          SELECT FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname <> 'tenant_scope'
            AND p.polpermissive AND (0 = ANY(p.polroles) OR $1::regrole::oid = ANY(p.polroles))
        )
        OR NOT EXISTS (
          SELECT FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_scope'
            AND p.polroles = ARRAY[$1::regrole::oid] AND p.polcmd = '*'
            AND p.polqual IS NOT NULL AND p.polwithcheck IS NOT NULL
        )
      )
  `,
    [role],
  )
  if (rows.length) throw new Error('Missing tenant isolation on ' + rows.map((t) => t.relname).join(', '))
}

async function verifyLogin(appUrl: string, role: string) {
  const app = new pg.Client({ connectionString: appUrl, connectionTimeoutMillis: 5000 })
  try {
    await app.connect()
    const result = await app.query('SELECT current_user AS role FROM public.schema_migrations LIMIT 1')
    if (result.rows[0]?.role !== role) throw new Error('Unexpected database role')
  } finally {
    await app.end()
  }
}

function migrationFailure(stage: string, error: pg.DatabaseError): Error {
  // PostgreSQL may put the expanded CREATE ROLE command into its error context.
  return new Error('Migration failed during ' + stage + ' (SQLSTATE ' + error.code + ')')
}

export async function migrate(adminUrl: string, appUrl: string, directory?: string): Promise<string[]> {
  const { role, password } = appCredentials(adminUrl, appUrl)
  const catalog = await readCatalog(directory)
  const client = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 5000 })
  let stage = 'database setup'
  let committed = false
  try {
    await client.connect()
    await client.query("BEGIN; SET LOCAL lock_timeout = '30s'; SET LOCAL search_path = public")
    await client.query('SELECT pg_advisory_xact_lock(547074742, 1)')
    await ensureLogin(client, role, password)
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
      )
    `)
    const { rows } = await client.query<Entry>(
      'SELECT name, checksum FROM public.schema_migrations ORDER BY name',
    )
    if (!isPrefix(rows, catalog)) throw new Error('Migration history or checksum mismatch')
    const pending = catalog.slice(rows.length)
    for (const migration of pending) {
      stage = migration.name
      await client.query(migration.sql)
      await client.query('INSERT INTO public.schema_migrations(name, checksum) VALUES ($1,$2)', [
        migration.name,
        migration.checksum,
      ])
    }
    stage = 'database permissions'
    await assertApplicationRole(client, role)
    await assertIsolation(client, role)
    await client.query('COMMIT')
    committed = true
    stage = 'application login verification after commit'
    await verifyLogin(appUrl, role)
    return pending.map((m) => m.name)
  } catch (error) {
    if (!committed) await client.query('ROLLBACK').catch(() => undefined)
    if (error instanceof pg.DatabaseError) throw migrationFailure(stage, error)
    throw error
  } finally {
    await client.end()
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const added = await migrate(process.env.DATABASE_ADMIN_URL ?? '', process.env.DATABASE_URL ?? '')
    console.log(added.length ? 'Applied: ' + added.join(', ') : 'Database is up to date.')
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Database migration failed')
    process.exitCode = 1
  }
}
