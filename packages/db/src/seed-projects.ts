import type {} from './m1-schema.js'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { isLoopback, type Config } from '../../adapters/src/config.js'
import { getMembership, type Db, type Tx } from './index.js'
import { smoke } from './seed.js'
import { provisionProject } from '../../domain/src/projects.js'

export const smokeProjects = {
  north: '10000000-0000-4000-8000-000000000001',
  south: '10000000-0000-4000-8000-000000000002',
  bug: '30000000-0000-4000-8000-000000000001',
  close: '40000000-0000-4000-8000-000000000001',
  fixed: '50000000-0000-4000-8000-000000000001',
} as const

async function seedShop(tx: Tx, which: 'north' | 'south') {
  const tenant_id = smoke[which]
  const project = smokeProjects[which]
  const isNorth = which === 'north'
  const user_id = isNorth ? smoke.anna : smoke.owner
  await sql`SELECT set_config('app.tenant_id',${tenant_id}::uuid::text,true)`.execute(tx)
  const existing = await tx
    .selectFrom('projects')
    .select(['id', 'key'])
    .where((eb) => eb.or([eb('id', '=', project), eb('key', '=', 'SHOP')]))
    .execute()
  if (existing.length) {
    if (existing.length === 1 && existing[0]!.id === project && existing[0]!.key === 'SHOP') return
    throw new Error('Existing project conflicts with the SHOP fixture')
  }
  const tenant = await tx
    .selectFrom('tenants')
    .select('id')
    .where('id', '=', tenant_id)
    .where('slug', '=', which)
    .executeTakeFirst()
  const actor = await getMembership(tx, tenant_id, user_id)
  if (!tenant || !actor) throw new Error('Seed the smoke identities before the projects')
  const ids = isNorth
    ? { project, bug: smokeProjects.bug, close: smokeProjects.close, fixed: smokeProjects.fixed }
    : { project }
  const ctx = {
    tenant_id,
    user_id,
    membership_id: actor.id,
    role: actor.role,
    access_revision: actor.access_revision,
    locale: 'ru',
    timezone: 'UTC',
    trace_id: randomUUID(),
  }
  await provisionProject(
    tx,
    ctx,
    { key: 'SHOP', name: 'SHOP', kind: 'SOFTWARE', template: 'STANDARD' },
    ids,
    isNorth
      ? [
          { user_id: smoke.ivan, role: 'member' },
          { user_id: smoke.elena, role: 'viewer' },
        ]
      : [{ user_id: smoke.pavel, role: 'member' }],
  )
  if (isNorth) {
    const ok = await sql`SELECT 1 FROM public.issue_types t, public.transitions tr, public.resolutions r
      WHERE t.id=${ids.bug}::uuid AND t.code='BUG' AND tr.id=${ids.close}::uuid AND tr.code='REVIEW_DONE'
      AND r.id=${ids.fixed}::uuid AND r.code='FIXED'`.execute(tx)
    if (!ok.rows.length) throw new Error('Existing dictionaries conflict with the SHOP fixture')
  }
  await tx
    .insertInto('issue_keys')
    .values(Array.from({ length: 41 }, (_, i) => ({ tenant_id, key: 'SHOP-' + (i + 1), is_current: false })))
    .execute()
  await tx.updateTable('projects').set({ next_number: 42 }).where('id', '=', project).execute()
}

/** Local, repeatable and atomic. Never reset a changed project, counter or grant. */
export async function seedProjects(db: Db, config: Config): Promise<void> {
  const url = new URL(config.DATABASE_URL)
  if (
    !config.local ||
    !['development', 'test'].includes(config.NODE_ENV) ||
    ![url.hostname, new URL(config.WEB_ORIGIN).hostname, config.API_HOST].every(isLoopback) ||
    ['host', 'hostaddr', 'service', 'options'].some((key) => url.searchParams.has(key)) ||
    (config.NODE_ENV === 'test' && !url.pathname.endsWith('_test'))
  ) {
    throw new Error('Project fixtures require an isolated local database')
  }
  await db.transaction().execute(async (tx) => {
    const connected = await sql<{
      ok: boolean
    }>`SELECT current_database()=${decodeURIComponent(url.pathname.slice(1))}
      AND current_user=${decodeURIComponent(url.username)} AS ok`.execute(tx)
    if (!connected.rows[0]?.ok) throw new Error('Seed connection does not match the configured database')
    await sql`SELECT pg_advisory_xact_lock(47001,2)`.execute(tx)
    await seedShop(tx, 'north')
    await seedShop(tx, 'south')
  })
}
