import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { AttachmentRow } from '../../db/src/attachment-schema.js'
import type { Attachment, AttachmentQuery } from '../../contracts/src/attachments.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { commentVisible, issueVisible, requireIssue } from './permissions.js'
import { paging } from './members.js'

export async function attachmentTarget(
  tx: Tx,
  ctx: Context,
  issueId: string,
  commentId?: string,
  write = false,
  lock = false,
) {
  const access = await requireIssue(tx, ctx, issueId, write ? 'file.add' : 'project.view')
  if (commentId) {
    const q = tx
      .selectFrom('comments as c')
      .select(['c.author_id', 'c.visibility'])
      .where('c.id', '=', commentId)
      .where('c.issue_id', '=', issueId)
      .where('c.deleted_at', 'is', null)
      .where(commentVisible(ctx))
    const comment = await (lock ? q.forShare('c') : q).executeTakeFirst()
    if (!comment) throw new Problem('NOT_FOUND')
    if (
      write &&
      ((comment.author_id !== ctx.user_id && !access.permissions.includes('comment.moderate')) ||
        !access.permissions.includes(comment.visibility === 'SHARED' ? 'comment.shared' : 'comment.internal'))
    )
      throw new Problem('FORBIDDEN')
  }
  return access
}

function visible(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('attachments as a')
    .innerJoin('issues as i', 'i.id', 'a.issue_id')
    .leftJoin('comments as c', 'c.id', 'a.comment_id')
    .leftJoin('attachment_objects as o', 'o.object_key', 'a.object_key')
    .selectAll('a')
    .select([
      'o.expires_at',
      'o.storage_version',
      'o.sha256',
      sql<string>`to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('precise'),
    ])
    .where(issueVisible(ctx, 'i', false))
    .where(
      sql<boolean>`(a.comment_id IS NULL OR (c.id IS NOT NULL AND c.deleted_at IS NULL AND ${commentVisible(ctx)}))`,
    )
    .where(sql<boolean>`(a.state='READY' OR a.uploader_id=${ctx.user_id}::uuid)`)
}
function canRemove(row: AttachmentRow, ctx: Context, permissions: string[]) {
  return permissions.includes(row.uploader_id === ctx.user_id ? 'file.add' : 'file.moderate')
}
function present(
  row: AttachmentRow & { expires_at: Date | null },
  ctx: Context,
  permissions: string[],
): Attachment {
  const {
    id,
    issue_id,
    comment_id,
    uploader_id,
    kind,
    filename,
    url,
    size_bytes,
    media_type,
    state,
    reason,
  } = row
  return {
    id,
    issue_id,
    comment_id,
    uploader_id,
    kind,
    filename,
    url,
    size_bytes,
    media_type,
    state,
    reason,
    version: Number(row.version),
    created_at: row.created_at.toISOString(),
    expires_at: state === 'PENDING' ? row.expires_at!.toISOString() : null,
    can_remove: canRemove(row, ctx, permissions),
  }
}

export async function requireAttachment(
  tx: Tx,
  ctx: Context,
  id: string,
  action: 'read' | 'upload' | 'remove' = 'read',
  lock = false,
) {
  if (ctx.role === 'customer') throw new Problem('FORBIDDEN')
  const q = visible(tx, ctx).where('a.id', '=', id)
  const row = await (lock ? q.forUpdate('a') : q).executeTakeFirst()
  // A DELETE retry can consult the tombstone only after the parent ACL check.
  if (!row || (row.deleted_at && (action !== 'remove' || lock))) throw new Problem('NOT_FOUND')
  const access = await requireIssue(tx, ctx, row.issue_id, action === 'upload' ? 'file.add' : 'project.view')
  if (action === 'upload' && (row.kind !== 'FILE' || row.uploader_id !== ctx.user_id))
    throw new Problem('FORBIDDEN')
  if (action === 'remove' && !canRemove(row, ctx, access.permissions)) throw new Problem('FORBIDDEN')
  return { row, access }
}

export async function getAttachment(tx: Tx, ctx: Context, id: string) {
  const { row, access } = await requireAttachment(tx, ctx, id)
  return present(row, ctx, access.permissions)
}

export async function downloadInfo(tx: Tx, ctx: Context, id: string) {
  const { row } = await requireAttachment(tx, ctx, id)
  if (row.kind !== 'FILE') throw new Problem('NOT_FOUND')
  if (row.state !== 'READY' || !row.storage_version || !row.object_key || !row.size_bytes || !row.sha256)
    throw new Problem('CONFLICT')
  return {
    key: row.object_key,
    version: row.storage_version,
    size: row.size_bytes,
    sha256: row.sha256,
    filename: row.filename,
  }
}

export async function listAttachments(
  tx: Tx,
  ctx: Context,
  secret: string,
  issueId: string,
  query: AttachmentQuery,
) {
  const access = await attachmentTarget(tx, ctx, issueId, query.comment_id)
  const page = paging(ctx, secret, 'attachments/' + issueId + '/' + (query.comment_id ?? ''), query)
  const cursor = page.position<{ at: string; id: string }>()
  let rows = visible(tx, ctx).where('a.issue_id', '=', issueId).where('a.deleted_at', 'is', null)
  rows = query.comment_id
    ? rows.where('a.comment_id', '=', query.comment_id)
    : rows.where('a.comment_id', 'is', null)
  if (cursor)
    rows = rows.where(sql<boolean>`(a.created_at,a.id)<(${cursor.at}::timestamptz,${cursor.id}::uuid)`)
  const data = await rows
    .orderBy('a.created_at', 'desc')
    .orderBy('a.id', 'desc')
    .limit(page.size + 1)
    .execute()
  const times = new Map(data.map((row) => [row.id, row.precise]))
  return page.finish(
    data.map((row) => present(row, ctx, access.permissions)),
    (item) => ({ at: times.get(item.id)!, id: item.id }),
  )
}
