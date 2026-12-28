import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/service-knowledge-schema.js'
import type { RequestRating } from '../../contracts/src/service-knowledge.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { emitEvent } from './events.js'
import { requirePortalRequest } from './service-access.js'

export async function customerRatingAccess(tx: Tx, ctx: Context, slug: string, id: string) {
  const { request } = await requirePortalRequest(tx, ctx, slug, id)
  if (request.requester_id !== ctx.user_id) throw new Problem('NOT_FOUND')
  return request
}
function requestReview(tx: Tx, ctx: Context, id: string) {
  return tx
    .selectFrom('service_requests as sr')
    .innerJoin('issues as i', 'i.id', 'sr.issue_id')
    .innerJoin('statuses as s', 's.id', 'i.status_id')
    .leftJoin('request_ratings as r', 'r.request_id', 'sr.id')
    .where('sr.id', '=', id)
    .where('sr.requester_id', '=', ctx.user_id)
    .select(['s.category', 'r.score', 'r.comment'])
}

// Called only after checking portal/request visibility. Other participants
// never receive the score or even an indication that feedback was submitted.
export async function portalRating(
  tx: Tx,
  ctx: Context,
  request_id: string,
): Promise<{ can_rate: boolean; rating: { score: number; comment: string } | null }> {
  const row = await requestReview(tx, ctx, request_id).executeTakeFirst()
  if (!row) return { can_rate: false, rating: null }
  const rating = row.score === null ? null : { score: row.score, comment: row.comment ?? '' }
  return { can_rate: row.category === 'DONE' && !rating, rating }
}

export async function rateRequest(
  tx: Tx,
  ctx: Context,
  slug: string,
  request_id: string,
  input: RequestRating,
) {
  const request = await customerRatingAccess(tx, ctx, slug, request_id)
  const status = await requestReview(tx, ctx, request_id).forShare('i').executeTakeFirst()
  if (status?.category !== 'DONE' || status.score !== null) throw new Problem('CONFLICT')
  const row = await tx
    .insertInto('request_ratings')
    .values({
      tenant_id: ctx.tenant_id,
      brand_id: request.brand_id,
      user_id: ctx.user_id,
      request_id,
      score: input.score,
      comment: input.comment ?? '',
    })
    .onConflict((c) => c.columns(['tenant_id', 'request_id']).doNothing())
    .returningAll()
    .executeTakeFirst()
  if (!row) throw new Problem('CONFLICT')
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'request_rating',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: 'request.rated',
    correlation_id: ctx.trace_id,
  })
  return { score: row.score, comment: row.comment }
}
