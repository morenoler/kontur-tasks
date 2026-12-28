import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { agentRequest } from './service-access.js'
import type { ServiceResponse } from '../../contracts/src/service.js'
import { createComment } from './comments.js'
import { bindUploads } from './service-uploads.js'
export async function recordRequestEvent(
  tx: Tx,
  ctx: Context,
  request_id: string,
  kind: string,
  comment_id: string | null = null,
) {
  await tx
    .insertInto('request_events')
    .values({ tenant_id: ctx.tenant_id, actor_id: ctx.user_id, request_id, kind, comment_id })
    .execute()
}
export async function replyAsAgent(
  tx: Tx,
  ctx: Context,
  id: string,
  input: ServiceResponse,
): Promise<string> {
  const request = await agentRequest(tx, ctx, id)
  const comment = await createComment(tx, ctx, request.issue_id, {
    body: input.body,
    visibility: input.visibility,
  })
  await bindUploads(tx, ctx, { agent: true }, request, input.attachment_ids, comment.id)
  await recordRequestEvent(
    tx,
    ctx,
    id,
    input.visibility === 'SHARED' ? 'request.agent_replied' : 'request.note',
    comment.id,
  )
  return comment.id
}
