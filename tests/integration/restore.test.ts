import { setup as issueFixture } from '../fixtures/sprints.js'
import { purgeIssues } from '../../apps/worker/src/deletions.js'
import { deletionJournal, replayInQuarantine } from '../../packages/adapters/src/deletion-journal.js'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import pg from 'pg'
import { sql } from 'kysely'
import { PutObjectCommand } from '@aws-sdk/client-s3'
import { temporaryObjects } from '../fixtures/objects.js'
import { privateStore } from '../../packages/adapters/src/objects.js'
import { temporaryDatabase } from '../fixtures/database.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { createBackup, inspectBackup, restoreBackup } from '../../packages/adapters/src/backup.js'
import { emitEvent } from '../../packages/domain/src/events.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'

for (const files of [false, true])
  test(
    files
      ? 'AC-Q1-02 Q1-06: recover pinned attachment versions after deletion and reconcile a quarantined snapshot'
      : 'Q1-06 encrypted snapshot restores history, roles and delivery positions in quarantine',
    { timeout: 120_000 },
    async (t) => {
      const source = await temporaryDatabase()
      const directory = await mkdtemp(join(tmpdir(), 'kontur-архив-'))
      const archive = join(directory, 'копия с пробелами.kbackup')
      const target = 'kontur_restore_' + randomBytes(12).toString('hex') + '_test'
      const key = randomBytes(32)
      const base = { adminUrl: source.adminUrl, appUrl: source.config.DATABASE_URL, archive, key }
      const store = files ? await temporaryObjects(source.config) : null
      if (store) t.after(store.close)
      const dest = files ? await temporaryObjects(source.config) : null
      if (dest) t.after(dest.close)
      const options = { ...base, sourceObjects: store?.config, restoreObjects: dest?.config }
      const object_key = smoke.north + '/quarantine/' + randomUUID()
      const original = Buffer.alloc(files ? 8 * 1024 * 1024 + 157 : 0, 'private file content ')
      const sha256 = createHash('sha256').update(original).digest('hex')
      const sourceStore = store && privateStore(store.config, store.client)
      const storage_version = await sourceStore?.put(object_key, original, sha256)
      const retainedKey = smoke.north + '/quarantine/' + randomUUID()
      const retained = Buffer.from('held for recovery')
      const retainedDigest = createHash('sha256').update(retained).digest('hex')
      const retainedVersion = await sourceStore?.put(retainedKey, retained, retainedDigest)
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
          if (retainedVersion) {
            await tx
              .insertInto('attachment_objects')
              .values({
                tenant_id,
                object_key: retainedKey,
                sha256: retainedDigest,
                storage_version: retainedVersion,
                action: null,
              })
              .execute()
            await tx
              .insertInto('attachments')
              .values({
                tenant_id,
                issue_id: issueId,
                uploader_id: actor_id,
                kind: 'FILE',
                filename: 'deleted.txt',
                object_key: retainedKey,
                size_bytes: retained.length,
                media_type: 'text/plain',
                state: 'READY',
                deleted_at: new Date(),
              })
              .execute()
            await tx
              .insertInto('attachment_holds')
              .values({ tenant_id, object_key: retainedKey, expires_at: new Date(Date.now() + 3600000) })
              .execute()
          }
          if (storage_version) {
            await tx
              .insertInto('attachment_objects')
              .values({ tenant_id, object_key, sha256, storage_version, action: null })
              .execute()
            for (const filename of ['original.txt', 'copy.txt']) {
              await tx
                .insertInto('attachments')
                .values({
                  tenant_id,
                  issue_id: issueId,
                  uploader_id: actor_id,
                  kind: 'FILE',
                  filename,
                  object_key,
                  size_bytes: original.length,
                  media_type: 'text/plain',
                  state: 'READY',
                })
                .execute()
            }
          }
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
        if (files) await assert.rejects(createBackup(base), { code: 'MISSING_OBJECT_BACKUP' })
        let changedAt = 0
        const snapshot = await createBackup(options, async () => {
          if (store)
            await store.client.send(
              new PutObjectCommand({
                Bucket: store.config.S3_BUCKET,
                Key: object_key,
                Body: Buffer.from('a later version'),
              }),
            )
          await withTenant(source.db, smoke.north, (tx) =>
            tx
              .updateTable('issues')
              .set({ summary: 'Later change', version: 2 })
              .where('id', '=', issueId)
              .execute(),
          )
          changedAt = (await source.manager.query('SELECT clock_timestamp() AS at')).rows[0].at.getTime()
        })
        if (store && storage_version && sourceStore) {
          assert.equal(snapshot.objects.count, 2)
          assert.equal(
            snapshot.objects.mode === 'embedded' && snapshot.objects.bytes,
            original.length + retained.length,
          )
          await sourceStore.remove(object_key, storage_version)
          await assert.rejects(sourceStore.get(object_key, storage_version, original.length, sha256))
          await assert.rejects(createBackup({ ...options, archive: join(directory, 'missing.kbackup') }), {
            code: 'MISSING_OBJECT_BACKUP',
          })
          await assert.rejects(restoreBackup(base, target, markCreated), { code: 'MISSING_OBJECT_BACKUP' })
          await assert.rejects(
            restoreBackup({ ...options, restoreObjects: store.config }, target, markCreated),
            { code: 'TARGET_EXISTS' },
          )
        }
        assert.deepEqual(await inspectBackup(archive, key), snapshot)
        const data = await readFile(archive)
        assert.equal(data.includes(privateText), false)
        assert.equal(data.includes(key), false)
        assert.equal(data.includes('private file content'), false)
        await assert.rejects(createBackup(options), { code: 'ARCHIVE_EXISTS' })
        await assert.rejects(restoreBackup({ ...options, key: randomBytes(32) }, target, markCreated), {
          code: 'INVALID_ARCHIVE',
        })
        const bad = join(directory, 'damaged.kbackup')
        const corrupted = Buffer.from(data)
        corrupted[60] = corrupted[60]! ^ 1
        for (const damaged of [
          corrupted,
          ...(files ? [Buffer.from(data).fill(1, data.length - 1_000_000, data.length - 999_980)] : []),
          data.subarray(0, data.length - 1),
          Buffer.concat([data, Buffer.from('x')]),
        ]) {
          await writeFile(bad, damaged)
          await assert.rejects(restoreBackup({ ...options, archive: bad }, target, markCreated), {
            code: 'INVALID_ARCHIVE',
          })
        }
        assert.equal(created, false)
        let retries = 0
        const started = Date.now()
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
          if (dest && storage_version) {
            const refs = await verify.query(
              `SELECT storage_version, object_key, sha256, size_bytes FROM attachments JOIN attachment_objects USING (tenant_id,object_key) WHERE issue_id=$1 AND state='READY' AND deleted_at IS NULL`,
              [issueId],
            )
            assert.equal(refs.rowCount, 2)
            const held = await verify.query(
              'SELECT storage_version FROM attachment_objects WHERE object_key=$1',
              [retainedKey],
            )
            assert.deepEqual(
              await privateStore(dest.config, dest.client).get(
                retainedKey,
                held.rows[0].storage_version,
                retained.length,
                retainedDigest,
              ),
              retained,
            )
            const [file, copy] = refs.rows
            assert.equal(file.storage_version, copy.storage_version)
            assert.notEqual(file.storage_version, storage_version)
            assert.deepEqual(
              await privateStore(dest.config, dest.client).get(
                file.object_key,
                file.storage_version,
                file.size_bytes,
                file.sha256,
              ),
              original,
            )
          }
          const history = await verify.query('SELECT after_data FROM issue_changes WHERE issue_id=$1', [
            issueId,
          ])
          assert.equal(history.rows[0].after_data.summary, privateText)
          const mail = await verify.query(`SELECT
        (SELECT count(*)::int FROM invitations WHERE mail_sent_at IS NULL) AS invitations,
        (SELECT count(*)::int FROM auth_tokens WHERE mail_sent_at IS NULL) AS resets,
        (SELECT count(*)::int FROM deliveries WHERE state='UNKNOWN') AS unknown,
        (SELECT attempt FROM deliveries WHERE consumer='external-test') AS external_attempts,
        (SELECT count(*)::int FROM deliveries WHERE state='PENDING') AS pending,
        (SELECT count(*)::int FROM processed_events) AS processed,
        (SELECT count(*)::int FROM event_journal) AS journal`)
          assert.equal(mail.rows[0].invitations, 1)
          assert.equal(mail.rows[0].resets, 1)
          assert.equal(mail.rows[0].unknown, 1)
          assert.equal(mail.rows[0].pending, 1)
          retries = mail.rows[0].external_attempts - 1
          assert.equal(retries, 0)
          assert.ok(mail.rows[0].processed >= 2)
          assert.equal(mail.rows[0].processed, mail.rows[0].journal)
          await verify.query('BEGIN READ ONLY')
          await verify.query('SET LOCAL ROLE ' + pg.escapeIdentifier(decodeURIComponent(app.username)))
          assert.equal((await verify.query('SELECT id FROM issues')).rowCount, 0)
          await verify.query("SELECT set_config('app.tenant_id',$1,true)", [smoke.south])
          assert.equal((await verify.query('SELECT id FROM issues WHERE id=$1', [issueId])).rowCount, 0)
          await verify.query("SELECT set_config('app.tenant_id',$1,true)", [smoke.north])
          assert.equal((await verify.query('SELECT id FROM issues WHERE id=$1', [issueId])).rowCount, 1)
          const rights = await verify.query('SELECT role FROM project_members WHERE user_id=$1', [
            smoke.elena,
          ])
          assert.equal(rights.rows[0].role, 'viewer')
          await verify.query('ROLLBACK')
        } finally {
          await verify.end()
        }
        const live = await withTenant(source.db, smoke.north, (tx) =>
          sql<{ version: string }>`SELECT version FROM issues WHERE id=${issueId}`.execute(tx),
        )
        assert.equal(live.rows[0]?.version, '2')
        if (files)
          t.diagnostic(
            JSON.stringify({
              snapshot_at: snapshot.snapshot_at,
              rpo_ms: changedAt - Date.parse(snapshot.snapshot_at),
              rto_ms: Date.now() - started,
              objects: snapshot.objects.count,
              bytes: original.length + retained.length,
              tables: restored.state.tables.length,
              repeated_external_attempts: retries,
            }),
          )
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

test(
  'W5-05 Q1-06: restoration replays a contiguous external journal before copying bytes, preserving holds and later key reservations',
  { timeout: 120000 },
  async (t) => {
    const fixture = await issueFixture(t)
    const source = { ...fixture, config: fixture.runtime }
    const directory = await mkdtemp(join(tmpdir(), 'kontur-erase-'))
    const store = await temporaryObjects(source.config)
    const dest = await temporaryObjects(source.config)
    t.after(store.close)
    t.after(dest.close)
    const target = 'kontur_restore_' + randomBytes(12).toString('hex') + '_test'
    const archive = join(directory, 'before.kbackup')
    const options = {
      adminUrl: source.adminUrl,
      appUrl: source.config.DATABASE_URL,
      archive,
      key: randomBytes(32),
      sourceObjects: store.config,
      restoreObjects: dest.config,
    }
    const data = Buffer.from('Private data')
    const checksum = createHash('sha256').update(data).digest('hex')
    const objects = privateStore(store.config, store.client)
    const restored = privateStore(dest.config, dest.client)
    const erase = async (row: { id: string; version: number }) => {
      assert.equal(
        (await source.anna.send('/issues/' + row.id, { method: 'DELETE', version: row.version })).statusCode,
        200,
      )
      await withTenant(source.db, smoke.north, (tx) =>
        sql`update public.issues set deleted_at=clock_timestamp()-interval '31 days' where id=${row.id}`.execute(
          tx,
        ),
      )
      assert.equal(await purgeIssues(source.db), 1)
    }
    let created = false
    try {
      const earlier = await source.add('Удалено до копирования')
      await erase(earlier)
      const issue = await source.add('Удалить после создания копии')
      const addFile = async (hold: boolean) => {
        const key = smoke.north + '/quarantine/' + randomUUID()
        const version = await objects.put(key, data, checksum)
        await withTenant(source.db, smoke.north, async (tx) => {
          await tx
            .insertInto('attachment_objects')
            .values({
              tenant_id: smoke.north,
              object_key: key,
              storage_version: version,
              sha256: checksum,
              action: null,
            })
            .execute()
          await tx
            .insertInto('attachments')
            .values({
              tenant_id: smoke.north,
              issue_id: issue.id,
              uploader_id: smoke.anna,
              kind: 'FILE',
              filename: 'секрет.txt',
              object_key: key,
              size_bytes: data.length,
              media_type: 'text/plain',
              state: 'READY',
            })
            .execute()
          if (hold)
            await tx
              .insertInto('attachment_holds')
              .values({ tenant_id: smoke.north, object_key: key, expires_at: new Date(Date.now() + 3600000) })
              .execute()
        })
        return key
      }
      const purged = await addFile(false)
      const held = await addFile(true)
      const before = await createBackup(options)
      assert.equal(before.objects.count, 2)
      await erase(issue)
      const later = await source.add('Выделенный после снимка номер')
      await erase(later)
      const after = await createBackup({ ...options, archive: join(directory, 'after.kbackup') })
      assert.equal(after.objects.count, 1)
      await restoreBackup(options, target, () => {
        created = true
      })
      const owner = new URL(source.adminUrl)
      owner.pathname = '/' + target
      const verify = new pg.Client({ connectionString: owner.href })
      await verify.connect()
      try {
        assert.equal((await verify.query('SELECT count(*)::int AS n FROM issue_purges')).rows[0].n, 3)
        assert.equal((await verify.query('SELECT count(*)::int AS n FROM attachments')).rows[0].n, 0)
        assert.equal(
          (await verify.query('SELECT key FROM issue_keys WHERE key=$1 AND NOT is_current', [later.key]))
            .rowCount,
          1,
        )
        const row = await verify.query(
          'SELECT summary,description,creator_id FROM issues WHERE id=$1 AND purged_at IS NOT NULL',
          [issue.id],
        )
        assert.deepEqual(row.rows, [{ summary: '—', description: '', creator_id: null }])
        assert.equal(await restored.find(purged), null)
        assert.ok(await restored.find(held))
        const journal = await deletionJournal(source.adminUrl, verify)
        try {
          await journal.apply()
          await journal.verify()
          await verify.query('BEGIN')
          await verify.query('UPDATE tenants SET purge_scope=gen_random_uuid()')
          await assert.rejects(journal.apply(), { code: 'PURGE_JOURNAL_MISMATCH' })
          await verify.query('ROLLBACK')
          await erase(await source.add('Очистка при восстановлении'))
          await assert.rejects(journal.verify(), { code: 'PURGE_JOURNAL_MISMATCH' })
        } finally {
          await journal.close()
        }
        const role = decodeURIComponent(new URL(options.appUrl).username)
        await assert.rejects(
          replayInQuarantine(verify, decodeURIComponent(owner.username), source.adminUrl),
          { code: 'ACCESS_MISMATCH' },
        )
        await replayInQuarantine(verify, role, source.adminUrl)
        assert.equal((await verify.query('SELECT count(*)::int AS n FROM issue_purges')).rows[0].n, 4)
      } finally {
        await verify.end()
      }
    } finally {
      if (created && /^kontur_restore_[0-9a-f]{24}_test$/.test(target))
        await source.manager.query('DROP DATABASE ' + pg.escapeIdentifier(target) + ' WITH (FORCE)')
      for (const name of await readdir(directory)) await unlink(join(directory, name))
      await rmdir(directory)
    }
  },
)
