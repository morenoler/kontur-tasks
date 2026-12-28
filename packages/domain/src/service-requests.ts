import { startApprovals } from './approval-rounds.js'
import { bindUploads } from './service-uploads.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import type { ServiceChannel } from '../../db/src/service-schema.js'
import type { PortalCreation, PortalReply } from '../../contracts/src/service.js'
import { requireFeature } from './features.js'
import { activeOffering } from './service-catalog.js'
import { mapAnswers } from './form-questions.js'
import { createServiceRequest } from './issues.js'
import { Problem } from './errors.js'
import { emitEvent } from './events.js'
import { startServiceCycles } from './service-sla.js'
import { getPortalRequest } from './service-read.js'
import { requirePortalRequest } from './service-access.js'
import { recordRequestEvent } from './service-replies.js'

export async function createPortalRequest(
  tx: Tx,
  ctx: Context,
  slug: string,
  input: PortalCreation,
  channel: ServiceChannel = 'PORTAL',
) {
  await requireFeature(tx, ctx, 'SERVICE')
  const { portal, found, actor } = await activeOffering(
    tx,
    ctx,
    slug,
    input.request_type_id,
    input.form_revision_id,
    channel,
  )
  const values = mapAnswers(found.schema, { revision_id: input.form_revision_id, answers: input.answers })
  const issue_id = await createServiceRequest(
    tx,
    actor,
    found.form_id,
    input.form_revision_id,
    values,
    'LINK_BEFORE_APPROVAL',
  )
  const issue = await tx
    .selectFrom('issues as i')
    .innerJoin('statuses as s', 's.id', 'i.status_id')
    .select(['i.summary', 'i.status_id', 's.category'])
    .where('i.id', '=', issue_id)
    .executeTakeFirstOrThrow()
  const public_status = found.status_map[issue.status_id]
  if (!public_status) throw new Problem('FORM_CHANGED')
  const tenant_id = ctx.tenant_id
  const row = await tx
    .insertInto('service_requests')
    .values({
      tenant_id,
      issue_id,
      requester_id: ctx.user_id,
      project_id: found.project_id,
      brand_id: portal.brand_id,
      portal_id: portal.id,
      channel,
      request_type_id: found.id,
      form_revision_id: found.form_revision_id,
      answers: input.answers,
      shared_org_id: null,
      public_status,
      closed: issue.category === 'DONE',
      public_summary: issue.summary,
      service_title: found.name,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await bindUploads(tx, ctx, { slug }, row, input.attachment_ids, null)
  await recordRequestEvent(tx, ctx, row.id, 'request.created')
  await startApprovals(tx, ctx, { issue: row.issue_id })
  await startServiceCycles(tx, ctx, row.id)
  await emitEvent(tx, {
    tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'service_request',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: 'request.created',
    correlation_id: ctx.trace_id,
    payload: { issue_id, request_type_id: found.id, channel },
  })
  return getPortalRequest(tx, ctx, slug, row.id)
}

export async function replyPortalRequest(
  tx: Tx,
  ctx: Context,
  slug: string,
  id: string,
  input: PortalReply,
  channel: ServiceChannel = 'PORTAL',
) {
  const { request, portal } = await requirePortalRequest(tx, ctx, slug, id)
  if (!portal.channels.includes(channel)) throw new Problem('FORBIDDEN')
  const tenant_id = ctx.tenant_id
  const row = await tx
    .insertInto('comments')
    .values({
      tenant_id,
      issue_id: request.issue_id,
      author_id: ctx.user_id,
      parent_id: null,
      body: input.body,
      visibility: 'SHARED',
      created_at: new Date(),
      updated_at: new Date(),
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await bindUploads(tx, ctx, { slug }, request, input.attachment_ids, row.id)
  await recordRequestEvent(tx, ctx, id, 'request.customer_replied', row.id)
  await emitEvent(tx, {
    tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'comment',
    aggregate_id: row.id,
    aggregate_version: 1,
    event_type: 'comment.created',
    correlation_id: ctx.trace_id,
    payload: { issue_id: request.issue_id, visibility: 'SHARED', parent_id: null },
  })
  return getPortalRequest(tx, ctx, slug, id)
}
