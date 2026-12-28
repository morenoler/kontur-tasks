import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { sql } from 'kysely'
import { readCatalog } from '../../packages/db/src/catalog.js'
import { migrate } from '../../packages/db/src/migrate.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { temporaryDatabase } from '../fixtures/database.js'

test('Q1-07 W5-03: upgrade existing CSV rows, keep previous workers compatible and roll back counters with data', async (t) => {
  const env = await temporaryDatabase(false)
  t.after(env.close)
  const dir = await mkdtemp(join(tmpdir(), 'kontur-csv-upgrade-'))
  t.after(async () => {
    for (const file of await readdir(dir)) await unlink(join(dir, file))
    await rmdir(dir)
  })
  const previous = (await readCatalog()).filter((m) => m.name < '042_')
  for (const m of previous) await writeFile(join(dir, m.name), m.sql)
  await migrate(env.adminUrl, env.config.DATABASE_URL, dir)
  await seedSmoke(env.db, env.config, randomBytes(24).toString('base64url'))
  const plan = randomUUID(),
    interactive = randomUUID(),
    other = randomUUID()
  for (const [tenant, owner, id] of [
    [smoke.north, smoke.anna, plan],
    [smoke.south, smoke.owner, other],
  ] as const) {
    await withTenant(env.db, tenant, async (tx) => {
      await sql`insert into public.batch_plans(id,tenant_id,actor_id,access_revision,operation)
       values(${id}::uuid,${tenant}::uuid,${owner}::uuid,1,'IMPORT')`.execute(tx)
      await sql`insert into public.batch_rows(tenant_id,plan_id,row_number,execution_order,group_id,state)
        select ${tenant}::uuid,${id}::uuid,n,n,gen_random_uuid(),state
        from unnest(array['SUCCEEDED','PENDING','PENDING','FAILED','SKIPPED']) with ordinality as record(state,n)`.execute(
        tx,
      )
    })
  }
  assert.ok((await env.upgrade()).includes('042_csv_capacity.sql'))
  const read = (tenant: string, id: string) =>
    withTenant(env.db, tenant, (tx) =>
      tx
        .selectFrom('batch_plans')
        .select([
          'import_total as total',
          'import_pending as pending',
          'import_success as success',
          'import_failed as failed',
        ])
        .where('id', '=', id)
        .executeTakeFirst(),
    )
  const initial = { total: 5, pending: 2, success: 1, failed: 2 }
  assert.deepEqual(await read(smoke.north, plan), initial)
  assert.deepEqual(await read(smoke.south, other), initial)
  assert.equal(await read(smoke.south, plan), undefined)
  const update = () =>
    withTenant(env.db, smoke.north, async (tx) => {
      await tx
        .updateTable('batch_rows')
        .set({ state: 'SUCCEEDED' })
        .where('plan_id', '=', plan)
        .where('row_number', '=', 2)
        .execute()
      throw new Error('rollback')
    })
  await assert.rejects(update(), /rollback/)
  assert.deepEqual(await read(smoke.north, plan), initial)
  // The previous worker changes row states and does not know about counters.
  await withTenant(env.db, smoke.north, async (tx) => {
    await tx
      .updateTable('batch_rows')
      .set({ state: 'SKIPPED' })
      .where('plan_id', '=', plan)
      .where('state', '=', 'PENDING')
      .execute()
    await tx
      .insertInto('batch_plans')
      .values({
        tenant_id: smoke.north,
        id: interactive,
        actor_id: smoke.anna,
        access_revision: '1',
        operation: 'EDIT',
      })
      .execute()
    await tx
      .insertInto('batch_rows')
      .values({
        tenant_id: smoke.north,
        plan_id: interactive,
        row_number: 1,
        group_id: randomUUID(),
        state: 'PENDING',
      })
      .execute()
  })
  assert.deepEqual(await read(smoke.north, plan), { total: 5, pending: 0, success: 1, failed: 4 })
  assert.deepEqual(await read(smoke.north, interactive), { total: 0, pending: 0, success: 0, failed: 0 })
  assert.deepEqual(await env.upgrade(), [])
  assert.deepEqual(await read(smoke.south, other), initial)
})
