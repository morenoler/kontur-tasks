// Executed inside the disposable API service. No system outside its internal
// Compose network participates, including the scanner and delivery providers.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { PutObjectCommand } from '@aws-sdk/client-s3'
import { objectClient, privateStore } from './dist/packages/adapters/src/objects.js'
import { createDb } from './dist/packages/db/src/index.js'
import { asMember } from './dist/packages/domain/src/context.js'
import { editIssue } from './dist/packages/domain/src/issues.js'
import { emitEvent } from './dist/packages/domain/src/events.js'

const env = process.env
assert.equal(new URL(env.DATABASE_URL).hostname, 'db')
assert.equal(new URL(env.DATABASE_URL).pathname, '/kontur_release_test')
assert.equal(env.S3_ENDPOINT, 'https://objects.release.test:9443')
assert.equal(env.S3_BUCKET, 'kontur-release-test')
assert.equal(env.NODE_ENV, 'production')

const prior = Buffer.from('File before incident.\n')
const later = Buffer.from('File after incident.\n')
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const client = objectClient(env)
const store = privateStore(env, client)
const step = process.argv[2]
const input = JSON.parse(process.argv[3])

async function edit() {
  const { user_id, tenant_id } = input
  const db = createDb(env.DATABASE_URL)
  try {
    await asMember(db, { user_id, tenant_id, trace_id: randomUUID() }, async (tx, ctx) => {
      const issue = await tx
        .selectFrom('issues')
        .select(['id', 'version'])
        .where('key', '=', 'CHECK-1')
        .executeTakeFirstOrThrow()
      const before = step === 'before'
      assert.equal(Number(issue.version), before ? 2 : 3)
      const updated = await editIssue(
        tx,
        ctx,
        issue.id,
        { description: before ? 'Keep this change' : 'After the restore point' },
        Number(issue.version),
      )
      assert.equal(updated.version, before ? 3 : 4)
      if (before) {
        // Stage a ready file directly. Scanning is covered by the separate attachment tests.
        const object_key = tenant_id + '/quarantine/' + randomUUID()
        const sha256 = digest(prior)
        const storage_version = await store.put(object_key, prior, sha256)
        await tx
          .insertInto('attachment_objects')
          .values({ tenant_id, object_key, sha256, storage_version, action: null })
          .execute()
        const file = await tx
          .insertInto('attachments')
          .values({
            tenant_id,
            issue_id: issue.id,
            uploader_id: user_id,
            kind: 'FILE',
            filename: 'recovery.txt',
            object_key,
            size_bytes: prior.length,
            media_type: 'text/plain',
            state: 'READY',
          })
          .returning('id')
          .executeTakeFirstOrThrow()
        // Model a previous external attempt with no definitive response.
        const event = await emitEvent(
          tx,
          {
            tenant_id,
            actor_id: user_id,
            aggregate_type: 'attachment',
            aggregate_id: file.id,
            aggregate_version: 1,
            event_type: 'attachment.created',
            correlation_id: randomUUID(),
          },
          ['external-test'],
        )
        await tx
          .updateTable('deliveries')
          .set({ state: 'UNKNOWN', error_code: 'NETWORK_ERROR', attempt: 1 })
          .where('event_id', '=', event)
          .executeTakeFirstOrThrow()
      } else {
        // Simulate a later object-store version, independently of application retries.
        const { object_key } = await tx
          .selectFrom('attachments')
          .select('object_key')
          .where('issue_id', '=', issue.id)
          .executeTakeFirstOrThrow()
        const newer = await client.send(
          new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: object_key, Body: later }),
          { abortSignal: AbortSignal.timeout(12000) },
        )
        assert(newer.VersionId && newer.VersionId !== 'null')
        await tx
          .updateTable('attachment_objects')
          .set({ storage_version: newer.VersionId, sha256: digest(later) })
          .where('object_key', '=', object_key)
          .executeTakeFirstOrThrow()
        await tx
          .updateTable('attachments')
          .set({ size_bytes: later.length })
          .where('object_key', '=', object_key)
          .executeTakeFirstOrThrow()
      }
    })
  } finally {
    await db.destroy()
  }
}

try {
  if (step === 'before' || step === 'after') await edit()
  else {
    assert.equal(step, 'read')
    const { key, version, bytes, sha256 } = input
    const newest = await store.find(key)
    assert(newest && newest !== version)
    assert((await store.get(key, newest, later.length, digest(later))).equals(later))
    assert((await store.get(key, version, bytes, sha256)).equals(prior))
  }
  console.log('recovery probe passed')
} finally {
  store.close()
}
