import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/comments-schema.js'
import { readRules, type NotificationEvent } from '../../contracts/src/notification-rules.js'
import type { Subject } from './audit.js'
import type { StoredEvent } from './events.js'
import { internalGrant, issueVisible, permissionsFor } from './permissions.js'

type Audience = { participants: string[]; watches: string[] }
const events: Record<string, NotificationEvent> = {
  'issue.created': 'CREATED',
  'issue.updated': 'UPDATED',
  'issue.converted': 'UPDATED',
  'issue.transitioned': 'TRANSITIONED',
  'issue.linked': 'LINKED',
  'issue.unlinked': 'LINKED',
  'comment.created': 'COMMENTED',
  'comment.updated': 'COMMENTED',
  'issue.worklogged': 'WORKLOGGED',
  'attachment.ready': 'ATTACHED',
}

// Compute a bounded set from actual relationships first. Authorization is
// evaluated twice: at the write and when the worker processes that event.
// Only a subscription with the same id survives both checks.
async function recipients(
  tx: Tx,
  ctx: Subject,
  issueId: string,
  event: NotificationEvent,
  payload: Record<string, unknown>,
) {
  const issue = await tx
    .selectFrom('issues as i')
    .innerJoin('projects as p', 'p.id', 'i.project_id')
    .select([
      'i.assignee_id',
      'i.reporter_id',
      'i.creator_id',
      'p.settings',
      sql<boolean>`exists (select 1 from public.issue_watchers w where w.tenant_id=i.tenant_id and w.issue_id=i.id)`.as(
        'watched',
      ),
    ])
    .where('i.id', '=', issueId)
    .executeTakeFirst()
  if (!issue) return []
  const groups = readRules(issue.settings.notifications)[event] ?? []
  if (!groups.length && !issue.watched) return []
  const direct = new Set<string>()
  if (groups.includes('ASSIGNEE') && issue.assignee_id) direct.add(issue.assignee_id)
  if (groups.includes('CREATOR')) direct.add(issue.creator_id)
  if (groups.includes('REPORTER')) direct.add(issue.reporter_id)
  // Actor-only messages cannot be delivered. Preserve independent watches,
  // comment participants and open approval rounds as other possible sources.
  if (
    !issue.watched &&
    !groups.includes('PARTICIPANTS') &&
    !groups.includes('APPROVERS') &&
    [...direct].every((id) => id === ctx.user_id)
  )
    return []
  const internal = payload.visibility === 'INTERNAL'
  const sources = [
    sql`SELECT unnest(${[...direct]}::uuid[]) AS user_id,NULL::uuid AS watch_id`,
    sql`SELECT user_id,id FROM public.issue_watchers WHERE tenant_id=${ctx.tenant_id}::uuid AND issue_id=${issueId}::uuid`,
  ]
  if (groups.includes('PARTICIPANTS'))
    sources.push(sql`SELECT DISTINCT author_id,NULL::uuid FROM public.comments
    WHERE tenant_id=${ctx.tenant_id}::uuid AND issue_id=${issueId}::uuid AND deleted_at IS NULL
    AND (visibility='SHARED' OR ${internal})`)
  if (groups.includes('APPROVERS'))
    sources.push(sql`SELECT v.user_id,NULL::uuid FROM public.approval_voters v
    JOIN public.approvals a ON a.tenant_id=v.tenant_id AND a.id=v.approval_id
    WHERE a.tenant_id=${ctx.tenant_id}::uuid AND a.issue_id=${issueId}::uuid AND a.state='OPEN'`)
  const subject = sql`candidate.user_id`
  const peer = typeof payload.linked_issue_id === 'string' ? payload.linked_issue_id : null
  const { rows } = await sql<{
    user_id: string
    watch_id: string | null
    role: Parameters<typeof permissionsFor>[0]['role']
    allows: string[]
    denies: string[]
  }>`
    WITH candidate AS (${sql.join(sources, sql` UNION `)})
    SELECT candidate.*,target.role,target.allows,target.denies FROM candidate
    JOIN public.issues i ON i.id=${issueId}::uuid
    JOIN public.project_access target ON target.tenant_id=i.tenant_id AND target.project_id=i.project_id AND target.user_id=candidate.user_id
    WHERE candidate.user_id <> ${ctx.user_id}::uuid AND ${issueVisible(ctx, 'i', true, subject)}
    ${internal ? sql`AND ${internalGrant('target')}` : sql``}
    ${peer ? sql`AND EXISTS (SELECT 1 FROM public.issues peer WHERE peer.id=${peer}::uuid AND ${issueVisible(ctx, 'peer', true, subject)})` : sql``}
  `.execute(tx)
  return rows.filter((row) => !row.watch_id || permissionsFor(row).includes('issue.watch'))
}

export async function forAudience(
  tx: Tx,
  ctx: Subject,
  issueId: string,
  kind: string,
  payload: Record<string, unknown>,
  consumers = ['journal'],
) {
  const event = events[kind]
  const rows = event ? await recipients(tx, ctx, issueId, event, payload) : []
  if (!rows.length) return { payload, consumers }
  const audience: Audience = { participants: [], watches: [] }
  for (const row of rows) {
    if (row.watch_id) audience.watches.push(row.watch_id)
    else audience.participants.push(row.user_id)
  }
  return { payload: { ...payload, audience }, consumers: [...consumers, 'audience-notice'] }
}

export async function currentAudience(tx: Tx, ctx: Subject, event: StoredEvent, issueId: string) {
  const frozen = event.payload.audience as Audience
  const participants = new Set(frozen.participants),
    watches = new Set(frozen.watches)
  const allowed = await recipients(tx, ctx, issueId, events[event.event_type]!, event.payload)
  const participating = new Set<string>(),
    watching = new Set<string>()
  for (const row of allowed) {
    if (row.watch_id && watches.has(row.watch_id)) watching.add(row.user_id)
    else if (!row.watch_id && participants.has(row.user_id)) participating.add(row.user_id)
  }
  return { participating, watching }
}
