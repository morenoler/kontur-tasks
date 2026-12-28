import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { StagedUpload } from '../../db/src/service-upload-schema.js'
import type { RequestRow } from '../../db/src/service-schema.js'
import type { StoredObject, AttachmentRow } from '../../db/src/attachment-schema.js'
import type { ServiceUpload, ServiceReservation } from '../../contracts/src/service-uploads.js'
import { maxFileSize, maxSelection, mediaForName } from '../../contracts/src/file-types.js'
import { requireFeature, changeQuota } from './features.js'
import { invalid, Problem, checkVersion } from './errors.js'
import { activeContext, type Context } from './context.js'
import { agentRequest, requirePortalRequest, requirePortal } from './service-access.js'
import { requireIssue } from './permissions.js'
import { attachmentEvent } from './attachment-events.js'
import { customerCatalog } from './service-catalog.js'

const now = sql<Date>`clock_timestamp()`
const day = sql<Date>`clock_timestamp()+interval '24 hours'`
const next = { version: sql<string>`version+1`, updated_at: now }
export type Audience = { slug: string } | { agent: true }
type Binding = { request_id?: string; form_revision_id?: string }
async function binding(tx: Tx, ctx: Context, target: Audience, scope: Binding) {
  await requireFeature(tx, ctx, 'SERVICE')
  await requireFeature(tx, ctx, 'FILES')
  if ('agent' in target) {
    if (!scope.request_id) throw new Problem('NOT_FOUND')
    const r = await agentRequest(tx, ctx, scope.request_id)
    await requireIssue(tx, ctx, r.issue_id, 'file.add')
    return { brand_id: r.brand_id, portal_id: r.portal_id, audience: 'AGENT' as const }
  }
  const portal = await requirePortal(tx, ctx, target.slug)
  if (!portal.channels.includes('PORTAL')) throw new Problem('FORBIDDEN')
  if (scope.request_id) await requirePortalRequest(tx, ctx, target.slug, scope.request_id)
  else {
    const catalog = await customerCatalog(tx, ctx, target.slug)
    if (!catalog.services.some((s) => s.form.revision_id === scope.form_revision_id))
      throw new Problem('FORM_CHANGED')
  }
  return { brand_id: portal.brand_id, portal_id: portal.id, audience: 'CUSTOMER' as const }
}
export async function uploadOwner(tx: Tx, ctx: Context, target: Audience, id: string, lock = false) {
  const query = tx
    .selectFrom('portal_uploads')
    .selectAll()
    .where('id', '=', id)
    .where('uploader_id', '=', ctx.user_id)
    .where('attachment_id', 'is', null)
  const row = await (lock ? query.forUpdate() : query).executeTakeFirst()
  if (!row || row.audience !== ('agent' in target ? 'AGENT' : 'CUSTOMER')) throw new Problem('NOT_FOUND')
  const home = await binding(tx, ctx, target, {
    request_id: row.request_id ?? undefined,
    form_revision_id: row.form_revision_id ?? undefined,
  })
  if (home.portal_id !== row.portal_id || home.brand_id !== row.brand_id) throw new Problem('NOT_FOUND')
  return row
}
export function uploadSummary(row: StagedUpload): ServiceUpload {
  const { id, version, filename, media_type, size_bytes, state, reason } = row
  return { id, version: Number(version), filename, media_type, size_bytes, state, reason }
}
export async function reserveUpload(tx: Tx, ctx: Context, target: Audience, body: ServiceReservation) {
  const { filename, media_type, size_bytes, sha256 } = body
  if (size_bytes > maxFileSize) throw new Problem('PAYLOAD_TOO_LARGE')
  if (mediaForName(filename) !== media_type) invalid('media_type', 'TYPE_MISMATCH')
  const parent = await binding(tx, ctx, target, body)
  const id = randomUUID()
  const object_key = ctx.tenant_id + '/quarantine/' + randomUUID()
  await changeQuota(tx, ctx, 'STORAGE_BYTES', size_bytes, 'staged:' + id)
  await tx
    .insertInto('attachment_objects')
    .values({ tenant_id: ctx.tenant_id, object_key, sha256, expires_at: day, next_at: day })
    .execute()
  const row = await tx
    .insertInto('portal_uploads')
    .values({
      ...parent,
      id,
      tenant_id: ctx.tenant_id,
      filename,
      media_type,
      size_bytes,
      object_key,
      request_id: body.request_id ?? null,
      form_revision_id: body.form_revision_id ?? null,
      uploader_id: ctx.user_id,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  return uploadSummary(row)
}
async function release(tx: Tx, staged: StagedUpload) {
  await changeQuota(tx, staged, 'STORAGE_BYTES', -staged.size_bytes, 'unstaged:' + staged.id)
}
export async function rejectUpload(tx: Tx, _ctx: Context, id: string, reason: 'CHECKSUM' | 'SIZE_MISMATCH') {
  const row = await tx
    .updateTable('portal_uploads')
    .set({ ...next, state: 'REJECTED', reason })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await release(tx, row)
}
export async function completeUpload(tx: Tx, ctx: Context, target: Audience, id: string, version: number) {
  const file = await uploadOwner(tx, ctx, target, id, true)
  checkVersion(file.version, version)
  if (file.state !== 'PENDING') throw new Problem('CONFLICT')
  const object = await tx
    .selectFrom('attachment_objects')
    .select(['id', 'action', 'storage_version', sql<boolean>`expires_at<=clock_timestamp()`.as('expired')])
    .where('object_key', '=', file.object_key)
    .forUpdate()
    .executeTakeFirstOrThrow()
  if (object.expired) throw new Problem('LINK_EXPIRED')
  if (!object.storage_version || object.action !== 'EXPIRE') throw new Problem('CONFLICT')
  await tx
    .updateTable('attachment_objects')
    .set({ action: 'SCAN', next_at: now, version: next.version })
    .where('id', '=', object.id)
    .execute()
  return uploadSummary(
    await tx
      .updateTable('portal_uploads')
      .set({ ...next, state: 'SCANNING' })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow(),
  )
}
export async function publishUpload(
  tx: Tx,
  object: StoredObject,
  file: StagedUpload,
  reason: AttachmentRow['reason'],
) {
  const current = await tx
    .selectFrom('portal_uploads')
    .selectAll()
    .where('id', '=', file.id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  const locked = await tx
    .selectFrom('attachment_objects')
    .select(['action', 'expires_at', sql<boolean>`expires_at<=clock_timestamp()`.as('expired')])
    .where('id', '=', object.id)
    .where('lease_id', '=', object.lease_id!)
    .forUpdate()
    .executeTakeFirst()
  if (!locked) return
  const update = tx.updateTable('attachment_objects').where('id', '=', object.id)
  const clear = { lease_id: null, lease_until: null }
  if (current.attachment_id || current.state !== file.state || locked.action !== object.action) {
    await update.set(clear).execute()
    return
  }
  if (locked.expired) reason = 'EXPIRED'
  if (!reason) {
    try {
      const ctx = await activeContext(tx, {
        tenant_id: file.tenant_id,
        user_id: file.uploader_id,
        trace_id: randomUUID(),
      })
      const portal = await tx
        .selectFrom('portals')
        .select('slug')
        .where('id', '=', file.portal_id)
        .executeTakeFirstOrThrow()
      await uploadOwner(
        tx,
        ctx,
        file.audience === 'CUSTOMER' ? { slug: portal.slug } : { agent: true },
        file.id,
      )
    } catch (e) {
      if (!(e instanceof Problem)) throw e
      reason = 'ACCESS_CHANGED'
    }
  }
  await tx
    .updateTable('portal_uploads')
    .set({ ...next, state: reason ? 'REJECTED' : 'READY', reason })
    .where('id', '=', file.id)
    .execute()
  if (reason) await release(tx, file)
  await update
    .set({
      ...clear,
      action: reason ? 'PURGE' : 'EXPIRE',
      next_at: reason ? now : locked.expires_at,
      attempt: 0,
      version: next.version,
    })
    .execute()
}

// Bind files in deterministic order in the same transaction as the issue or
// reply. Neither a second command nor a stale client can attach them again.
export async function bindUploads(
  tx: Tx,
  ctx: Context,
  scope: Audience,
  r: RequestRow,
  ids: string[],
  comment_id: string | null,
) {
  if (ids.length > maxSelection || new Set(ids).size !== ids.length) invalid('attachment_ids', 'FILE_LIMIT')
  for (const id of [...ids].sort()) {
    const staged = await uploadOwner(tx, ctx, scope, id, true)
    if (
      staged.portal_id !== r.portal_id ||
      (comment_id ? staged.request_id !== r.id : staged.form_revision_id !== r.form_revision_id)
    )
      throw new Problem('NOT_FOUND')
    if (staged.state !== 'READY') invalid('attachment_ids', 'NOT_READY')
    const object = await tx
      .updateTable('attachment_objects')
      .set({ action: null, version: next.version })
      .where('object_key', '=', staged.object_key)
      .where('action', '=', 'EXPIRE')
      .where('storage_version', 'is not', null)
      .where('expires_at', '>', now)
      .where('lease_id', 'is', null)
      .returning('id')
      .executeTakeFirst()
    if (!object) throw new Problem('LINK_EXPIRED')
    await release(tx, staged)
    const row = await tx
      .insertInto('attachments')
      .values({
        tenant_id: ctx.tenant_id,
        id,
        issue_id: r.issue_id,
        comment_id,
        uploader_id: ctx.user_id,
        kind: 'FILE',
        filename: staged.filename,
        size_bytes: staged.size_bytes,
        media_type: staged.media_type,
        object_key: staged.object_key,
        state: 'READY',
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    await tx
      .updateTable('portal_uploads')
      .set({ ...next, attachment_id: row.id })
      .where('id', '=', staged.id)
      .execute()
    await attachmentEvent(tx, ctx, row, 'attachment.ready')
  }
}

export function visibleFile() {
  return sql<boolean>`((f.comment_id IS NULL AND EXISTS(
 SELECT FROM public.portal_uploads pu WHERE pu.tenant_id=f.tenant_id AND pu.attachment_id=f.id AND pu.form_revision_id IS NOT NULL AND pu.audience='CUSTOMER'
 )) OR EXISTS (SELECT FROM public.comments c WHERE c.tenant_id=f.tenant_id AND c.issue_id=f.issue_id AND c.id=f.comment_id
 AND c.visibility='SHARED' AND c.deleted_at IS NULL AND (c.parent_id IS NULL OR EXISTS(
 SELECT FROM public.comments root WHERE root.id=c.parent_id AND root.visibility='SHARED'))))`
}
export async function portalDownload(tx: Tx, ctx: Context, slug: string, requestId: string, id: string) {
  await requireFeature(tx, ctx, 'SERVICE')
  await requireFeature(tx, ctx, 'FILES')
  const { request } = await requirePortalRequest(tx, ctx, slug, requestId)
  const row = await tx
    .selectFrom('attachments as f')
    .innerJoin('attachment_objects as o', 'o.object_key', 'f.object_key')
    .select([
      'o.object_key as key',
      'o.storage_version as version',
      'o.sha256',
      'f.size_bytes as size',
      'f.filename',
    ])
    .where('f.id', '=', id)
    .where('f.issue_id', '=', request.issue_id)
    .where('f.kind', '=', 'FILE')
    .where('f.state', '=', 'READY')
    .where('f.deleted_at', 'is', null)
    .where('o.purged_at', 'is', null)
    .where(visibleFile())
    .executeTakeFirst()
  if (!row?.size || !row.version) throw new Problem('NOT_FOUND')
  return { ...row, size: row.size, version: row.version }
}
