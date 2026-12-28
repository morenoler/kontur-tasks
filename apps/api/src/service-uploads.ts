import type { ServiceReservation } from '../../../packages/contracts/src/service-uploads.js'
import { privateStore } from '../../../packages/adapters/src/objects.js'
import {
  type Audience,
  reserveUpload,
  uploadOwner,
  uploadSummary,
  completeUpload,
  rejectUpload,
  portalDownload,
} from '../../../packages/domain/src/service-uploads.js'
import { requirePortal, agentRequest } from '../../../packages/domain/src/service-access.js'
import { downloadContent, uploadContent } from '../../../packages/domain/src/file-transfer.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { downloadResponse } from './attachments.js'
import { requireSession, type Routes, type HttpContext, type TenantContext } from './http.js'

function subject(ctx: HttpContext) {
  return { tenant_id: ctx.params.tenant_id!, user_id: requireSession(ctx).user_id, trace_id: ctx.req.id }
}
export function registerServiceUploads(routes: Routes) {
  const { db, config } = routes.services
  const store = privateStore(config)
  routes.router.addHook('onClose', async () => {
    store.close()
  })
  for (const prefix of ['portal', 'service']) {
    const target = (ctx: HttpContext): Audience =>
      prefix === 'portal' ? { slug: ctx.params.slug! } : { agent: true }
    const check = (ctx: TenantContext) => uploadOwner(ctx.tx, ctx.actor, target(ctx), ctx.params.id!)
    routes.tenant(
      prefix + '.uploadReserve',
      (ctx) =>
        reserveUpload(ctx.tx, ctx.actor, target(ctx), {
          ...(ctx.body as ServiceReservation),
          ...(prefix === 'service' ? { request_id: ctx.params.id! } : {}),
        }),
      async ({ tx, actor, params }) => {
        if (prefix === 'portal') await requirePortal(tx, actor, params.slug!)
        else await agentRequest(tx, actor, params.id!)
      },
    )
    routes.tenant(prefix + '.uploadStatus', async (ctx) => uploadSummary(await check(ctx)))
    routes.tenant(
      prefix + '.uploadComplete',
      (ctx) => completeUpload(ctx.tx, ctx.actor, target(ctx), ctx.params.id!, ctx.version!),
      check,
    )
    routes.add(prefix + '.uploadContent', async (ctx) => {
      if (ctx.req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/octet-stream')
        throw new Problem('BAD_REQUEST')
      await uploadContent(
        db,
        store,
        subject(ctx),
        { id: ctx.params.id!, version: ctx.version!, key: ctx.key! },
        ctx.body as AsyncIterable<Buffer>,
        {
          load: (tx, actor, id, lock) => uploadOwner(tx, actor, target(ctx), id, lock),
          reject: rejectUpload,
        },
      )
      return { status: 204 }
    })
  }
  routes.add('portal.file', async (ctx) => {
    const { data, filename } = await downloadContent(
      db,
      store,
      subject(ctx),
      ctx.params.file_id!,
      (tx, actor, id) => portalDownload(tx, actor, ctx.params.slug!, ctx.params.id!, id),
    )
    return downloadResponse(filename, data)
  })
}
