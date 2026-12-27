import type { ClientBase } from 'pg'

// No inherited capabilities, database ownership or DDL rights for the application.
// Check every new physical connection, including when a URL was changed after migration.
export async function assertApplicationRole(client: ClientBase, expected?: string): Promise<void> {
  const { rowCount } = await client.query(
    `
    SELECT 1
    FROM pg_catalog.pg_roles r
    JOIN pg_catalog.pg_database d ON d.datname = current_database()
    WHERE r.rolname = coalesce($1::name, current_user)
      AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
      AND d.datdba <> r.oid
      AND NOT has_schema_privilege(r.oid, 'public', 'CREATE')
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members WHERE member = r.oid)
      AND NOT EXISTS (
        SELECT FROM pg_catalog.pg_class WHERE relowner = r.oid AND relnamespace = 'public'::regnamespace
      )
  `,
    [expected ?? null],
  )
  if (rowCount !== 1)
    throw new Error('Unsafe application role. Use a dedicated, unprivileged PostgreSQL login.')
}

export async function initConnection(client: ClientBase): Promise<void> {
  await client.query("SET search_path = pg_catalog, public; SET TIME ZONE 'UTC'; SET DateStyle TO 'ISO, YMD'")
  await assertApplicationRole(client)
  await client.query("SELECT set_config('app.tenant_id', '', false)")
}
