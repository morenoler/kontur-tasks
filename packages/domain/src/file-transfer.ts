import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Db } from '../../db/src/index.js'
import type { Subject } from './audit.js'
import { asMember } from './context.js'
import { changeState, requestPurge } from './attachment-events.js'
import { downloadInfo, requireAttachment } from './attachment-read.js'
import { checkVersion, Problem, invalid } from './errors.js'
import { maxFileSize } from '../../contracts/src/file-types.js'

interface ObjectStore {
  put(key: string, data: Buffer, sha256: string): Promise<string>
  get(key: string, version: string, size: number, sha256: string): Promise<Buffer>
}
type Command = { id: string; version: number; key: string }
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
async function buffer(stream: AsyncIterable<Buffer>) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const part of stream) {
    size += part.length
    if (size > maxFileSize) throw new Problem('PAYLOAD_TOO_LARGE')
    chunks.push(part)
  }
  return Buffer.concat(chunks, size)
}

// An upload has one identity, one request fingerprint and one immutable
// successful response (204). Persist a lease before I/O. A retry following
// a lost response verifies the existing version instead of replacing it.
export async function uploadContent(
  db: Db,
  store: ObjectStore,
  actor: Subject,
  command: Command,
  stream: AsyncIterable<Buffer>,
) {
  const { id, version } = command
  await asMember(db, actor, (tx, ctx) => requireAttachment(tx, ctx, id, 'upload'))
  const data = await buffer(stream)
  const hash = digest(data),
    key = digest(command.key),
    fingerprint = digest(version + ':' + hash)
  const lease_id = randomUUID()
  const ticket = await asMember(db, actor, async (tx, ctx) => {
    const { row } = await requireAttachment(tx, ctx, id, 'upload', true)
    const object = await tx
      .selectFrom('attachment_objects')
      .selectAll()
      .select([
        sql<boolean>`lease_until>clock_timestamp()`.as('busy'),
        sql<boolean>`expires_at<=clock_timestamp()`.as('expired'),
      ])
      .where('object_key', '=', row.object_key!)
      .forUpdate()
      .executeTakeFirstOrThrow()
    if (object.upload_key) {
      if (object.upload_key !== key) throw new Problem('CONFLICT')
      if (object.upload_fingerprint !== fingerprint) throw new Problem('KEY_REUSED')
      if (object.storage_version) return null
    }
    if (object.expired || row.reason === 'EXPIRED') throw new Problem('LINK_EXPIRED')
    if (row.reason === 'SIZE_MISMATCH' || row.reason === 'CHECKSUM') invalid('content', row.reason)
    checkVersion(row.version, version)
    if (row.state !== 'PENDING' || object.action !== 'EXPIRE') throw new Problem('CONFLICT')
    if (object.busy) throw new Problem('IN_PROGRESS', undefined, 1)
    const mismatch =
      row.size_bytes !== data.length ? 'SIZE_MISMATCH' : object.sha256 !== hash ? 'CHECKSUM' : null
    await tx
      .updateTable('attachment_objects')
      .set({
        upload_key: key,
        upload_fingerprint: fingerprint,
        lease_id: mismatch ? null : lease_id,
        lease_until: mismatch ? null : sql<Date>`clock_timestamp()+interval '60 seconds'`,
      })
      .where('id', '=', object.id)
      .execute()
    if (mismatch) {
      await changeState(tx, ctx, id, 'REJECTED', mismatch)
      await requestPurge(tx, object.object_key)
    }
    return { mismatch, object }
  })
  if (!ticket) return
  if (ticket.mismatch) invalid('content', ticket.mismatch)
  let storage_version: string
  try {
    storage_version = await store.put(ticket.object.object_key, data, hash)
  } catch {
    await asMember(db, actor, async (tx) => {
      await tx
        .updateTable('attachment_objects')
        .set({ lease_id: null, lease_until: null })
        .where('id', '=', ticket.object.id)
        .where('lease_id', '=', lease_id)
        .execute()
    })
    throw new Problem('DEPENDENCY_UNAVAILABLE')
  }
  await asMember(db, actor, async (tx, ctx) => {
    await requireAttachment(tx, ctx, id, 'upload', true)
    const uploaded = await tx
      .updateTable('attachment_objects')
      .set({ storage_version, lease_id: null, lease_until: null, version: sql<string>`version+1` })
      .where('id', '=', ticket.object.id)
      .where('lease_id', '=', lease_id)
      .where('action', '=', 'EXPIRE')
      .where('expires_at', '>', sql<Date>`clock_timestamp()`)
      .returning('id')
      .executeTakeFirst()
    if (!uploaded) throw new Problem('LINK_EXPIRED')
  })
}

export async function downloadContent(db: Db, store: ObjectStore, actor: Subject, id: string) {
  const check = () => asMember(db, actor, (tx, ctx) => downloadInfo(tx, ctx, id))
  const target = await check()
  const { key, version, size, sha256, filename } = target
  const data = await store.get(key, version, size, sha256).catch(() => {
    throw new Problem('DEPENDENCY_UNAVAILABLE')
  })
  // Access may have been revoked while the object was being fetched.
  const current = await check()
  if (current.key !== key || current.version !== version) throw new Problem('CONFLICT')
  return { data, filename }
}
