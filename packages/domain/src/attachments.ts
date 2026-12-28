import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import type { Reservation, ScanAccepted } from '../../contracts/src/attachments.js'
import { maxFileSize, maxSelection, mediaForName } from '../../contracts/src/file-types.js'
import { lockAccessibleIssue } from './issues.js'
import { attachmentTarget, getAttachment, requireAttachment } from './attachment-read.js'
import { attachmentEvent, changeState, detach } from './attachment-events.js'
import { Problem, invalid, checkVersion } from './errors.js'

export async function reserveAttachment(tx: Tx, ctx: Context, issue_id: string, input: Reservation) {
  await lockAccessibleIssue(tx, ctx, issue_id, 'file.add')
  await attachmentTarget(tx, ctx, issue_id, input.comment_id, true, true)
  const { tenant_id, user_id: uploader_id } = ctx
  const common = {
    tenant_id,
    issue_id,
    uploader_id,
    filename: input.filename,
    comment_id: input.comment_id ?? null,
  }
  if (input.kind === 'LINK') {
    const row = await tx
      .insertInto('attachments')
      .values({ ...common, kind: 'LINK', url: input.url, state: 'READY' })
      .returningAll()
      .executeTakeFirstOrThrow()
    await attachmentEvent(tx, ctx, row, 'attachment.ready')
    return getAttachment(tx, ctx, row.id)
  }
  if (input.size_bytes > maxFileSize) throw new Problem('PAYLOAD_TOO_LARGE')
  if (mediaForName(input.filename) !== input.media_type) invalid('media_type', 'TYPE_MISMATCH')
  if (input.selection_id) {
    const batch = tenant_id + '/' + uploader_id + '/' + input.selection_id
    await sql`select pg_advisory_xact_lock(hashtextextended(${batch}::text,7))`.execute(tx)
    const count = await tx
      .selectFrom('attachments')
      .select(sql<number>`count(*)::int`.as('total'))
      .where('uploader_id', '=', uploader_id)
      .where('selection_id', '=', input.selection_id)
      .executeTakeFirstOrThrow()
    if (count.total >= maxSelection) invalid('selection_id', 'FILE_LIMIT')
  }
  const object_key = tenant_id + '/quarantine/' + randomUUID()
  await tx.insertInto('attachment_objects').values({ tenant_id, object_key, sha256: input.sha256 }).execute()
  const row = await tx
    .insertInto('attachments')
    .values({
      ...common,
      object_key,
      kind: 'FILE',
      selection_id: input.selection_id ?? null,
      size_bytes: input.size_bytes,
      media_type: input.media_type,
      state: 'PENDING',
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await attachmentEvent(tx, ctx, row, 'attachment.pending')
  return getAttachment(tx, ctx, row.id)
}

export async function completeAttachment(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number,
): Promise<ScanAccepted> {
  const { row } = await requireAttachment(tx, ctx, id, 'upload', true)
  checkVersion(row.version, version)
  if (row.state !== 'PENDING' || !row.storage_version) throw new Problem('CONFLICT')
  const object = await tx
    .updateTable('attachment_objects')
    .set({
      action: 'SCAN',
      next_at: sql<Date>`clock_timestamp()`,
      version: sql<string>`version+1`,
    })
    .where('object_key', '=', row.object_key!)
    .where('action', '=', 'EXPIRE')
    .where('expires_at', '>', sql<Date>`clock_timestamp()`)
    .returning('id')
    .executeTakeFirst()
  if (!object) throw new Problem('LINK_EXPIRED')
  const updated = await changeState(tx, ctx, id, 'SCANNING')
  return { id, version: Number(updated.version), scan_id: object.id, state: 'SCANNING' }
}

export async function removeAttachment(tx: Tx, ctx: Context, id: string, version: number) {
  const { row } = await requireAttachment(tx, ctx, id, 'remove', true)
  checkVersion(row.version, version)
  await detach(tx, ctx, id)
}
