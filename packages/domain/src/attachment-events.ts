import { sql } from 'kysely'
import type { AttachmentRow } from '../../db/src/attachment-schema.js'
import type { Tx } from '../../db/src/index.js'
import { audit, type Subject } from './audit.js'
import { emitEvent } from './events.js'
import { forAudience } from './notification-audience.js'

export async function attachmentEvent(tx: Tx, ctx: Subject, row: AttachmentRow, action: string) {
  const { issue_id, comment_id } = row
  const visibility = comment_id
    ? (
        await tx
          .selectFrom('comments')
          .select('visibility')
          .where('id', '=', comment_id)
          .executeTakeFirstOrThrow()
      ).visibility
    : 'SHARED'
  const payload = { issue_id, comment_id, visibility, state: row.state }
  const delivery = await forAudience(tx, ctx, issue_id, action, payload)
  await audit(tx, ctx, {
    action,
    target_type: 'attachment',
    target_id: row.id,
    changes: { state: row.state, kind: row.kind },
  })
  await emitEvent(
    tx,
    {
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      aggregate_type: 'attachment',
      aggregate_id: row.id,
      aggregate_version: row.version,
      event_type: action,
      correlation_id: ctx.trace_id,
      payload: delivery.payload,
    },
    delivery.consumers,
  )
}

export async function requestPurge(tx: Tx, key: string) {
  const object = await tx
    .selectFrom('attachment_objects')
    .select(['id', 'purged_at'])
    .where('object_key', '=', key)
    .forUpdate()
    .executeTakeFirstOrThrow()
  if (object.purged_at) return
  const other = await tx
    .selectFrom('attachments')
    .select('id')
    .where('object_key', '=', key)
    .where('deleted_at', 'is', null)
    .where('state', '!=', 'REJECTED')
    .executeTakeFirst()
  if (!other)
    await tx
      .updateTable('attachment_objects')
      .set({
        action: 'PURGE',
        attempt: 0,
        next_at: sql<Date>`clock_timestamp()`,
        version: sql<string>`version+1`,
      })
      .where('id', '=', object.id)
      .execute()
}

export async function detach(tx: Tx, ctx: Subject, id: string) {
  const row = await tx
    .updateTable('attachments')
    .set({ deleted_at: sql<Date>`clock_timestamp()`, version: sql<string>`version+1` })
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .returningAll()
    .executeTakeFirst()
  if (!row) return
  if (row.object_key) await requestPurge(tx, row.object_key)
  await attachmentEvent(tx, ctx, row, 'attachment.removed')
}

export async function detachCommentFiles(tx: Tx, ctx: Subject, commentId: string) {
  const rows = await tx
    .selectFrom('attachments')
    .select('id')
    .where('comment_id', '=', commentId)
    .where('deleted_at', 'is', null)
    .orderBy('object_key')
    .orderBy('id')
    .forUpdate()
    .execute()
  for (const row of rows) await detach(tx, ctx, row.id)
}

export async function changeState(
  tx: Tx,
  ctx: Subject,
  id: string,
  state: 'SCANNING' | 'REJECTED' | 'READY',
  reason: AttachmentRow['reason'] = null,
) {
  const row = await tx
    .updateTable('attachments')
    .set({ state, reason, version: sql<string>`version+1` })
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .returningAll()
    .executeTakeFirstOrThrow()
  await attachmentEvent(tx, ctx, row, 'attachment.' + state.toLowerCase())
  return row
}
