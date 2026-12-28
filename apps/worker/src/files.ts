import { publishUpload } from '../../../packages/domain/src/service-uploads.js'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { FileScanner } from '../../../packages/adapters/src/clamav.js'
import { ObjectMismatch, type ObjectStore } from '../../../packages/adapters/src/objects.js'
import { listActiveTenantIds, withTenant, type Db, type Tx } from '../../../packages/db/src/index.js'
import type { AttachmentRow, StoredObject } from '../../../packages/db/src/attachment-schema.js'
import { changeState } from '../../../packages/domain/src/attachment-events.js'
import { attachmentTarget } from '../../../packages/domain/src/attachment-read.js'
import { activeContext } from '../../../packages/domain/src/context.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { matchesFile } from '../../../packages/domain/src/file-format.js'

const now = sql<Date>`clock_timestamp()`
const clear = { lease_id: null, lease_until: null }
async function take(tx: Tx) {
  const selected = await tx
    .selectFrom('attachment_objects')
    .selectAll()
    .where('action', 'is not', null)
    .where('next_at', '<=', now)
    .where(sql<boolean>`(lease_until IS NULL OR lease_until<=clock_timestamp())`)
    .orderBy('next_at')
    .orderBy('id')
    .limit(1)
    .forUpdate()
    .skipLocked()
    .executeTakeFirst()
  if (!selected) return
  const key = selected.object_key
  if (selected.action === 'PURGE') {
    const live = await tx
      .selectFrom('attachments')
      .select('id')
      .where('object_key', '=', key)
      .where('deleted_at', 'is', null)
      .where('state', '!=', 'REJECTED')
      .executeTakeFirst()
    const retained = await tx
      .selectFrom('attachment_holds')
      .select('expires_at')
      .where('object_key', '=', key)
      .where('expires_at', '>', now)
      .orderBy('expires_at', 'desc')
      .executeTakeFirst()
    if (live || retained) {
      await tx
        .updateTable('attachment_objects')
        .set({ ...clear, action: live ? null : 'PURGE', next_at: retained?.expires_at ?? now })
        .where('id', '=', selected.id)
        .execute()
      return
    }
  }
  const file =
    selected.action === 'PURGE'
      ? undefined
      : ((await tx
          .selectFrom('attachments')
          .selectAll()
          .where('object_key', '=', key)
          .where('deleted_at', 'is', null)
          .where('state', '=', selected.action === 'SCAN' ? 'SCANNING' : 'PENDING')
          .executeTakeFirst()) ??
        (await tx
          .selectFrom('portal_uploads')
          .selectAll()
          .where('object_key', '=', key)
          .where('attachment_id', 'is', null)
          .executeTakeFirstOrThrow()))
  const object = await tx
    .updateTable('attachment_objects')
    .set({
      attempt: selected.attempt + 1,
      lease_id: randomUUID(),
      lease_until: sql<Date>`clock_timestamp()+interval '60 seconds'`,
    })
    .where('id', '=', selected.id)
    .returningAll()
    .executeTakeFirstOrThrow()
  return { object, file }
}

async function inspect(
  store: ObjectStore,
  scan: FileScanner,
  object: StoredObject,
  file: Pick<AttachmentRow, 'filename' | 'size_bytes'>,
): Promise<AttachmentRow['reason']> {
  if (object.action === 'EXPIRE') return 'EXPIRED'
  try {
    const data = await store.get(object.object_key, object.storage_version!, file.size_bytes!, object.sha256)
    if ((await scan(data)) !== 'CLEAN') return 'INFECTED'
    return (await matchesFile(file.filename, data)) ? null : 'TYPE_MISMATCH'
  } catch (error) {
    if (error instanceof ObjectMismatch) return 'CHECKSUM'
    throw error
  }
}

async function publish(tx: Tx, object: StoredObject, file: AttachmentRow, reason: AttachmentRow['reason']) {
  const current = await tx
    .selectFrom('attachments')
    .select(['state', 'deleted_at'])
    .where('id', '=', file.id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  const locked = await tx
    .selectFrom('attachment_objects')
    .select('action')
    .where('id', '=', object.id)
    .where('lease_id', '=', object.lease_id!)
    .forUpdate()
    .executeTakeFirst()
  if (!locked) return
  const update = tx.updateTable('attachment_objects').where('id', '=', object.id)
  if (current.deleted_at || current.state !== file.state || locked.action !== object.action) {
    await update.set(clear).execute()
    return
  }
  const actor = { tenant_id: object.tenant_id, user_id: file.uploader_id, trace_id: randomUUID() }
  if (!reason) {
    try {
      const ctx = await activeContext(tx, actor)
      await attachmentTarget(tx, ctx, file.issue_id, file.comment_id ?? undefined, true)
    } catch (error) {
      if (!(error instanceof Problem)) throw error
      reason = 'ACCESS_CHANGED'
    }
  }
  await changeState(tx, actor, file.id, reason ? 'REJECTED' : 'READY', reason)
  await update
    .set({
      ...clear,
      action: reason ? 'PURGE' : null,
      attempt: 0,
      next_at: now,
      version: sql<string>`version+1`,
    })
    .execute()
}

// Neither object store traffic nor scanner I/O holds a database connection.
// A stale worker cannot confirm a later lease, restore a deleted reference or
// approve a different object version.
export async function processFiles(db: Db, store: ObjectStore, scan: FileScanner, signal?: AbortSignal) {
  let done = 0
  for (const tenant of await listActiveTenantIds(db)) {
    if (signal?.aborted) break
    const job = await withTenant(db, tenant, take)
    if (!job) continue
    const { object, file } = job
    done++
    try {
      if (file) {
        const reason = await inspect(store, scan, object, file)
        await withTenant(db, tenant, (tx) =>
          'audience' in file ? publishUpload(tx, object, file, reason) : publish(tx, object, file, reason),
        )
      } else {
        const version = object.storage_version ?? (await store.find(object.object_key))
        if (version) await store.remove(object.object_key, version)
        await withTenant(db, tenant, (tx) =>
          tx
            .updateTable('attachment_objects')
            .set({ ...clear, action: null, purged_at: now, version: sql<string>`version+1` })
            .where('id', '=', object.id)
            .where('lease_id', '=', object.lease_id!)
            .execute(),
        )
      }
    } catch {
      // An outage cannot turn a quarantined attachment into a download. Cap
      // backoff while continuing to retry even after a long scanner outage.
      const seconds = [1, 5, 30, 120, 600][Math.min(4, object.attempt - 1)]!
      await withTenant(db, tenant, (tx) =>
        tx
          .updateTable('attachment_objects')
          .set({
            ...clear,
            next_at: sql<Date>`clock_timestamp()+(${seconds}::int*(1+random()*0.1))*interval '1 second'`,
          })
          .where('id', '=', object.id)
          .where('lease_id', '=', object.lease_id!)
          .execute(),
      )
    }
  }
  return done
}
