import type { AttachmentQuery, Reservation } from '../../../packages/contracts/src/attachments.js'
import { privateStore } from '../../../packages/adapters/src/objects.js'
import { maxFileSize } from '../../../packages/contracts/src/file-types.js'
import {
  attachmentTarget,
  getAttachment,
  listAttachments,
  requireAttachment,
} from '../../../packages/domain/src/attachment-read.js'
import {
  completeAttachment,
  removeAttachment,
  reserveAttachment,
} from '../../../packages/domain/src/attachments.js'
import { downloadContent, uploadContent } from '../../../packages/domain/src/file-transfer.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { requireSession, type HttpContext, type Routes } from './http.js'

function actor(ctx: HttpContext) {
  return { tenant_id: ctx.params.tenant_id!, user_id: requireSession(ctx).user_id, trace_id: ctx.req.id }
}
export function registerAttachments(routes: Routes) {
  const { db, config } = routes.services
  const store = privateStore(config)
  routes.router.addHook('onClose', async () => {
    store.close()
  })
  // Preserve the body stream until CSRF, rate limits and attachment access
  // have been checked. The portal uses this same bounded parser.
  routes.router.addContentTypeParser('application/octet-stream', (req, payload, done) => {
    if (
      !['attachment.upload', 'portal.uploadContent', 'service.uploadContent'].includes(
        req.routeOptions.config.operationId ?? '',
      )
    )
      return done(new Problem('BAD_REQUEST'))
    if (Number(req.headers['content-length']) > maxFileSize) return done(new Problem('PAYLOAD_TOO_LARGE'))
    done(null, payload)
  })
  routes.tenant('attachment.list', ({ tx, actor, secret, params, query }) =>
    listAttachments(tx, actor, secret, params.id!, query as AttachmentQuery),
  )
  routes.tenant('attachment.get', ({ tx, actor, params }) => getAttachment(tx, actor, params.id!))
  routes.tenant(
    'attachment.reserve',
    ({ tx, actor, params, body }) => reserveAttachment(tx, actor, params.id!, body as Reservation),
    ({ tx, actor, params, body }) =>
      attachmentTarget(tx, actor, params.id!, (body as Reservation).comment_id, true),
  )
  routes.tenant(
    'attachment.complete',
    ({ tx, actor, params, version }) => completeAttachment(tx, actor, params.id!, version!),
    ({ tx, actor, params }) => requireAttachment(tx, actor, params.id!, 'upload'),
  )
  routes.tenant(
    'attachment.remove',
    ({ tx, actor, params, version }) => removeAttachment(tx, actor, params.id!, version!),
    ({ tx, actor, params }) => requireAttachment(tx, actor, params.id!, 'remove'),
  )
  routes.add('attachment.upload', async (ctx) => {
    if (ctx.req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/octet-stream')
      throw new Problem('BAD_REQUEST')
    await uploadContent(
      db,
      store,
      actor(ctx),
      { id: ctx.params.id!, version: ctx.version!, key: ctx.key! },
      ctx.body as AsyncIterable<Buffer>,
    )
    return { status: 204 }
  })
  routes.add('attachment.content', async (ctx) => {
    const { data, filename } = await downloadContent(db, store, actor(ctx), ctx.params.id!)
    return downloadResponse(filename, data)
  })
}
export function downloadResponse(filename: string, data: Buffer) {
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (character) => '%' + character.charCodeAt(0).toString(16),
  )
  return {
    status: 200,
    body: data,
    headers: {
      'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encoded}`,
      'Content-Type': 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  }
}
