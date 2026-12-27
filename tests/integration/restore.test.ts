import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import pg from 'pg'
import { sql } from 'kysely'
import { temporaryDatabase } from '../fixtures/database.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { createBackup, inspectBackup, restoreBackup } from '../../packages/adapters/src/backup.js'
import { emitEvent } from '../../packages/domain/src/events.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'

test(
  'Q1-06 encrypted snapshot restores history, roles and delivery positions in quarantine',
  { timeout: 120_000 },
  async () => {
    const source = await temporaryDatabase()
    const directory = await mkdtemp(join(tmpdir(), 'kontur-архив-'))
    const archive = join(directory, 'копия с пробелами.kbackup')
    const target = 'kontur_restore_' + randomBytes(12).toString('hex') + '_test'
    const key = randomBytes(32)
    const options = { adminUrl: source.adminUrl, appUrl: source.config.DATABASE_URL, archive, key }
    let created = false
    const markCreated = () => {
      created = true
    }
    try {
      await seedSmoke(source.db, source.config, randomUUID())
      await seedProjects(source.db, source.config)
      await drainOnce(source.db)
      const issueId = randomUUID()
      const privateText = 'Тест закрытой копии ' + randomUUID()
      await withTenant(source.db, smoke.north, async (tx) => {
        const tenant_id = smoke.north
        const actor_id = smoke.anna
        const workflow = await tx
          .selectFrom('scheme_bindings as b')
          .innerJoin('workflow_versions as w', 'w.id', 'b.workflow_version_id')
          .select(['w.id', 'w.initial_status_id'])
          .where('b.project_id', '=', smokeProjects.north)
          .where('b.type_id', '=', smokeProjects.bug)
          .executeTakeFirstOrThrow()
        const priority = await tx
          .selectFrom('priorities')
          .select('id')
          .where('code', '=', 'NORMAL')
          .executeTakeFirstOrThrow()
        await tx
          .insertInto('issues')
          .values({
            id: issueId,
            tenant_id,
            project_id: smokeProjects.north,
            key: 'SHOP-42',
            summary: privateText,
            creator_id: actor_id,
            reporter_id: actor_id,
            type_id: smokeProjects.bug,
            workflow_version_id: workflow.id,
            status_id: workflow.initial_status_id,
            priority_id: priority.id,
          })
          .execute()
        await tx.insertInto('issue_keys').values({ tenant_id, key: 'SHOP-42', issue_id: issueId }).execute()
        await tx
          .updateTable('projects')
          .set({ next_number: 43 })
          .where('id', '=', smokeProjects.north)
          .execute()
        await tx
          .insertInto('issue_changes')
          .values({
            tenant_id,
            issue_id: issueId,
            issue_version: 1,
            actor_id,
            kind: 'created',
            after_data: { summary: privateText },
          })
          .execute()
        const event_id = await emitEvent(
          tx,
          {
            tenant_id,
            actor_id,
            aggregate_type: 'issue',
            aggregate_id: issueId,
            aggregate_version: 1,
            event_type: 'issue.created',
            correlation_id: randomUUID(),
          },
          ['journal', 'external-test'],
        )
        await tx
          .updateTable('deliveries')
          .set({ state: 'UNKNOWN', error_code: 'NETWORK_ERROR', attempt: 1 })
          .where('event_id', '=', event_id)
          .where('consumer', '=', 'external-test')
          .execute()
        await tx
          .insertInto('auth_tokens')
          .values({
            user_id: actor_id,
            purpose: 'reset',
            digest: randomUUID(),
            expires_at: new Date(Date.now() + 60_000),
          })
          .execute()
        await tx
          .insertInto('invitations')
          .values({
            tenant_id,
            email: 'pending@example.test',
            invited_by: actor_id,
            digest: randomUUID(),
            roles: ['member'],
            expires_at: new Date(Date.now() + 60_000),
          })
          .execute()
      })
      const snapshot = await createBackup(options, async () => {
        await withTenant(source.db, smoke.north, (tx) =>
          tx
            .updateTable('issues')
            .set({ summary: 'Later change', version: 2 })
            .where('id', '=', issueId)
            .execute(),
        )
      })
      assert.deepEqual(await inspectBackup(archive, key), snapshot)
      const data = await readFile(archive)
      assert.equal(data.includes(privateText), false)
      assert.equal(data.includes(key), false)
      await assert.rejects(createBackup(options), { code: 'ARCHIVE_EXISTS' })
      await assert.rejects(restoreBackup({ ...options, key: randomBytes(32) }, target, markCreated), {
        code: 'INVALID_ARCHIVE',
      })
      const bad = join(directory, 'damaged.kbackup')
      const corrupted = Buffer.from(data)
      corrupted[60] = corrupted[60]! ^ 1
      for (const damaged of [
        corrupted,
        data.subarray(0, data.length - 1),
        Buffer.concat([data, Buffer.from('x')]),
      ]) {
        await writeFile(bad, damaged)
        await assert.rejects(restoreBackup({ ...options, archive: bad }, target, markCreated), {
          code: 'INVALID_ARCHIVE',
        })
      }
      assert.equal(created, false)
      const restored = await restoreBackup(options, target, markCreated)
      assert.equal(created, true)
      assert.deepEqual(restored, snapshot)
      await assert.rejects(restoreBackup(options, target), { code: 'TARGET_EXISTS' })
      const owner = new URL(source.adminUrl)
      const app = new URL(source.config.DATABASE_URL)
      app.pathname = owner.pathname = '/' + target
      const blocked = new pg.Client({ connectionString: app.href, connectionTimeoutMillis: 5000 })
      try {
        await assert.rejects(blocked.connect(), { code: '42501' })
      } finally {
        await blocked.end()
      }
      const verify = new pg.Client({ connectionString: owner.href })
      try {
        await verify.connect()
        const row = await verify.query('SELECT summary,version FROM issues WHERE id=$1', [issueId])
        assert.deepEqual(row.rows, [{ summary: privateText, version: '1' }])
        const history = await verify.query('SELECT after_data FROM issue_changes WHERE issue_id=$1', [
          issueId,
        ])
        assert.equal(history.rows[0].after_data.summary, privateText)
        const mail = await verify.query(`SELECT
        (SELECT count(*)::int FROM invitations WHERE mail_sent_at IS NULL) AS invitations,
        (SELECT count(*)::int FROM auth_tokens WHERE mail_sent_at IS NULL) AS resets,
        (SELECT count(*)::int FROM deliveries WHERE state='UNKNOWN') AS unknown,
        (SELECT count(*)::int FROM deliveries WHERE state='PENDING') AS pending,
        (SELECT count(*)::int FROM processed_events) AS processed,
        (SELECT count(*)::int FROM event_journal) AS journal`)
        assert.equal(mail.rows[0].invitations, 1)
        assert.equal(mail.rows[0].resets, 1)
        assert.equal(mail.rows[0].unknown, 1)
        assert.equal(mail.rows[0].pending, 1)
        assert.ok(mail.rows[0].processed >= 2)
        assert.equal(mail.rows[0].processed, mail.rows[0].journal)
        await verify.query('BEGIN READ ONLY')
        await verify.query('SET LOCAL ROLE ' + pg.escapeIdentifier(decodeURIComponent(app.username)))
        assert.equal((await verify.query('SELECT id FROM issues')).rowCount, 0)
        await verify.query("SELECT set_config('app.tenant_id',$1,true)", [smoke.south])
        assert.equal((await verify.query('SELECT id FROM issues WHERE id=$1', [issueId])).rowCount, 0)
        await verify.query("SELECT set_config('app.tenant_id',$1,true)", [smoke.north])
        assert.equal((await verify.query('SELECT id FROM issues WHERE id=$1', [issueId])).rowCount, 1)
        const rights = await verify.query('SELECT role FROM project_members WHERE user_id=$1', [smoke.elena])
        assert.equal(rights.rows[0].role, 'viewer')
        await verify.query('ROLLBACK')
      } finally {
        await verify.end()
      }
      const live = await withTenant(source.db, smoke.north, (tx) =>
        sql<{ version: string }>`SELECT version FROM issues WHERE id=${issueId}`.execute(tx),
      )
      assert.equal(live.rows[0]?.version, '2')
    } finally {
      try {
        if (created && /^kontur_restore_[0-9a-f]{24}_test$/.test(target)) {
          await source.manager.query('DROP DATABASE ' + pg.escapeIdentifier(target) + ' WITH (FORCE)')
        }
      } finally {
        await source.close()
        for (const name of await readdir(directory)) await unlink(join(directory, name))
        await rmdir(directory)
      }
    }
  },
)
