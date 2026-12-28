import type { Tx } from '../../db/src/index.js'
import type { StoredEvent } from './events.js'
import { activeContext } from './context.js'
import { hasFeature } from './features.js'
import { quietUntil, type SilentPeriod } from './quiet-hours.js'
import { portalApproval } from './service-approvals.js'
import { requirePortalRequest } from './service-access.js'
import { sql } from 'kysely'

// Rebuild from current authorization on every attempt, including the end
// of quiet hours. Links do not carry permissions or submit a vote.
export async function portalMail(tx: Tx, event: StoredEvent, now: Date) {
  const n = await tx
    .selectFrom('portal_notices as n')
    .innerJoin('users as u', 'u.id', 'n.user_id')
    .innerJoin('service_requests as r', 'r.id', 'n.request_id')
    .innerJoin('portals as p', 'p.id', 'r.portal_id')
    .innerJoin('tenants as t', 't.id', 'n.tenant_id')
    .select([
      'n.user_id',
      'n.request_id',
      'n.approval_id',
      'n.comment_id',
      'n.tenant_id',
      'p.slug',
      't.slug as tenant',
      'u.email',
      'u.preferences',
    ])
    .where('n.id', '=', event.aggregate_id)
    .where('u.email_verified_at', 'is not', null)
    .executeTakeFirst()
  if (
    !n ||
    n.preferences.email !== true ||
    n.preferences[n.approval_id ? 'approvals' : 'participating'] === false ||
    !(await hasFeature(tx, n, 'SERVICE'))
  )
    return null
  const actor = await activeContext(tx, {
    tenant_id: n.tenant_id,
    user_id: n.user_id,
    trace_id: event.correlation_id,
  })
  const base = '/t/' + encodeURIComponent(n.tenant) + '/portal/' + encodeURIComponent(n.slug)
  const en = actor.locale.startsWith('en')
  let url: string, title: string
  if (n.approval_id) {
    const card = await portalApproval(tx, actor, n.slug, n.approval_id)
    if (!card.can_vote) return null
    url = base + '/approvals/' + card.id
    title = en ? 'A decision is requested' : 'Требуется ваше решение'
  } else {
    const { request } = await requirePortalRequest(tx, actor, n.slug, n.request_id)
    const reply = await tx
      .selectFrom('comments as c')
      .select('c.id')
      .where('c.issue_id', '=', request.issue_id)
      .where('c.id', '=', n.comment_id!)
      .where('c.deleted_at', 'is', null)
      .where('c.visibility', '=', 'SHARED')
      .where(
        sql<boolean>`(c.parent_id IS NULL OR EXISTS (SELECT FROM public.comments root WHERE root.id=c.parent_id AND root.visibility='SHARED'))`,
      )
      .executeTakeFirst()
    if (!reply) return null
    url = base + '/requests/' + n.request_id
    title = en ? 'A reply to your request' : 'Новый ответ по обращению'
  }
  const until = quietUntil(now, actor.timezone, n.preferences.quiet_hours as SilentPeriod | undefined)
  if (until) return { kind: 'DEFER' as const, until }
  return {
    kind: 'EMAIL' as const,
    to: n.email,
    title,
    body: en ? 'Sign in to the portal to view details.' : 'Чтобы посмотреть подробности, войдите на портал.',
    url,
  }
}
