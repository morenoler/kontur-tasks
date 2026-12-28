import { activeChangeVoters, changeNoticeVisible } from './ops-change-notice.js'
import { ruleMessageVisible } from './rule-message.js'
import { incidentNoticeVisible } from './ops-notice.js'
import { currentAudience } from './notification-audience.js'
import type { Subject } from './audit.js'
import type {} from '../../db/src/comments-schema.js'
import { sql } from 'kysely'
import type { IssueRef, Person } from '../../contracts/src/types.js'
import type { Page } from '../../contracts/src/client.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { checkVersion, Problem } from './errors.js'
import { emitEvent, type StoredEvent } from './events.js'
import { paging } from './members.js'
import { commentVisible, internalGrant, issueVisible } from './permissions.js'

export interface NotificationItem {
  id: string
  issue: IssueRef
  actor: Person
  message?: string
  incident?: { project_key: string; service_id: string; incident_id: string }
  change?: { project_key: string; service_id: string; change_id: string }
  kind: 'ASSIGNED' | 'MENTIONED' | 'WORKFLOW' | 'APPROVAL' | 'PARTICIPATING' | 'WATCHING' | 'INCIDENT'
  read: boolean
  created_at: string
  version: number
}

function mentioned(body: string) {
  const ids = new Set<string>()
  let fenced: string | undefined
  for (const line of body.split('\n')) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (!fenced) fenced = fence
      else if (fence.startsWith(fenced)) fenced = undefined
      continue
    }
    if (fenced) continue
    const text = line.replace(/`[^`]*`/g, '')
    const pattern = /(?<!\\)@\[[^\]\r\n]{1,160}\]\(user:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\)/giu
    for (const match of text.matchAll(pattern)) ids.add(match[1]!.toLowerCase())
  }
  return ids
}

async function signal(tx: Tx, ctx: Subject, id: string, version: string) {
  const consumers = version === '1' ? await scheduleChannels(tx, id) : ['journal']
  await emitEvent(
    tx,
    {
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      aggregate_type: 'notification',
      aggregate_id: id,
      aggregate_version: version,
      event_type: version === '1' ? 'notification.created' : 'notification.updated',
      correlation_id: ctx.trace_id,
    },
    consumers,
  )
}

export const notificationPreference = {
  ASSIGNED: 'assigned',
  MENTIONED: 'mentions',
  WORKFLOW: 'workflow',
  APPROVAL: 'approvals',
  WATCHING: 'watching',
  PARTICIPATING: 'participating',
  INCIDENT: 'workflow',
} as const
// A concurrent or retried worker may find a lower-priority reason for the
// same event. Keep one inbox item and preserve its read status.
const priority = sql`ARRAY['WATCHING','PARTICIPATING','WORKFLOW','MENTIONED','ASSIGNED','APPROVAL']::text[]`
async function notify(
  tx: Tx,
  ctx: Subject,
  issueId: string,
  eventId: string,
  kind: NotificationItem['kind'],
  ids: Set<string>,
  ruleMessage?: string,
) {
  if (kind !== 'APPROVAL' && !ruleMessage) ids.delete(ctx.user_id)
  if (!ids.size) return
  const source = await tx
    .selectFrom('outbox_events')
    .select(['aggregate_type', 'aggregate_id'])
    .where('id', '=', eventId)
    .where('actor_id', '=', ctx.user_id)
    .executeTakeFirst()
  if (!source) throw new Problem('NOT_FOUND')
  let comment_id: string | null = null
  let internal = false
  if (!ruleMessage && source.aggregate_type === 'attachment') {
    const ref = await tx
      .selectFrom('attachments')
      .select('comment_id')
      .where('id', '=', source.aggregate_id)
      .where('issue_id', '=', issueId)
      .where('state', '=', 'READY')
      .where('deleted_at', 'is', null)
      .executeTakeFirst()
    if (!ref) return
    comment_id = ref.comment_id
  }
  if (ruleMessage) {
    if (kind !== 'WORKFLOW') throw new Problem('VALIDATION_ERROR')
  } else if (source.aggregate_type === 'comment' || comment_id) {
    const comment = await tx
      .selectFrom('comments')
      .select(['id', 'visibility'])
      .where('id', '=', comment_id ?? source.aggregate_id)
      .where('issue_id', '=', issueId)
      .where('deleted_at', 'is', null)
      .executeTakeFirst()
    if (!comment) return
    internal = comment.visibility === 'INTERNAL'
    comment_id = comment.id
  } else if (source.aggregate_type === 'change_window' && kind === 'APPROVAL') {
    ids = await activeChangeVoters(tx, ctx, issueId, eventId, ids)
    if (!ids.size) return
  } else if (source.aggregate_type === 'approval' && kind === 'APPROVAL') {
    const round = await tx
      .selectFrom('approvals')
      .select('id')
      .where('id', '=', source.aggregate_id)
      .where('issue_id', '=', issueId)
      .where('state', '=', 'OPEN')
      .executeTakeFirst()
    if (!round) return
  } else if (
    source.aggregate_type !== 'attachment' &&
    (source.aggregate_type !== 'issue' || source.aggregate_id !== issueId)
  )
    throw new Problem('CONFLICT')
  // Project access for each recipient is independent from the author's access.
  const allowed = await tx
    .selectFrom('issues as i')
    .innerJoin('project_access as target', 'target.project_id', 'i.project_id')
    .innerJoin('users as recipient', 'recipient.id', 'target.user_id')
    .select('target.user_id')
    .where('i.id', '=', issueId)
    .where(
      sql<boolean>`(recipient.preferences -> ${notificationPreference[kind]}::text) is distinct from 'false'::jsonb`,
    )
    .where(issueVisible(ctx, 'i', true, sql`target.user_id`))
    .$if(internal, (q) => q.where(internalGrant('target')))
    .where('target.user_id', 'in', [...ids])
    .orderBy('target.user_id')
    .execute()
  if (!allowed.length) return
  const rows = await tx
    .insertInto('notifications')
    .values(
      allowed.map(({ user_id }) => ({
        tenant_id: ctx.tenant_id,
        user_id,
        actor_id: ctx.user_id,
        issue_id: issueId,
        event_id: eventId,
        kind,
        message: ruleMessage ?? null,
        comment_id,
        created_at: sql<Date>`clock_timestamp()`,
      })),
    )
    .onConflict((c) =>
      c
        .columns(['tenant_id', 'event_id', 'user_id', 'channel'])
        .doUpdateSet({
          kind: sql<NotificationItem['kind']>`excluded.kind`,
          version: sql<string>`notifications.version+1`,
          updated_at: sql<Date>`clock_timestamp()`,
        })
        .where(
          sql<boolean>`array_position(${priority},excluded.kind)>array_position(${priority},notifications.kind)`,
        ),
    )
    .returning(['id', 'version'])
    .execute()
  for (const row of rows) await signal(tx, ctx, row.id, row.version)
}

/** Process a committed transition. Resolve access and preferences at delivery
 * time, even when a retry runs much later. Assignment takes precedence. */
export async function workflowNotice(tx: Tx, event: StoredEvent) {
  if (!event.actor_id || event.aggregate_type !== 'issue' || event.event_type !== 'issue.transitioned')
    throw new Problem('CONFLICT')
  const actor = { tenant_id: event.tenant_id, user_id: event.actor_id, trace_id: event.correlation_id }
  const { assigned, notify: recipients } = event.payload as { assigned: string | null; notify: string[] }
  if (assigned) await notify(tx, actor, event.aggregate_id, event.id, 'ASSIGNED', new Set([assigned]))
  await notify(tx, actor, event.aggregate_id, event.id, 'WORKFLOW', new Set(recipients))
}

export async function audienceNotice(tx: Tx, event: StoredEvent) {
  if (!event.actor_id || !event.payload.audience) throw new Problem('CONFLICT')
  const issueId = event.aggregate_type === 'issue' ? event.aggregate_id : String(event.payload.issue_id)
  const actor = { tenant_id: event.tenant_id, user_id: event.actor_id, trace_id: event.correlation_id }
  const { participating, watching } = await currentAudience(tx, actor, event, issueId)
  await notify(tx, actor, issueId, event.id, 'PARTICIPATING', participating)
  await notify(tx, actor, issueId, event.id, 'WATCHING', watching)
}

export async function approvalNotice(tx: Tx, event: StoredEvent) {
  if (!event.actor_id || event.aggregate_type !== 'approval' || event.event_type !== 'approval.opened')
    throw new Problem('CONFLICT')
  const list = await tx
    .selectFrom('approval_voters as v')
    .innerJoin('approvals as a', 'a.id', 'v.approval_id')
    .select(['a.issue_id', 'v.user_id'])
    .where('v.approval_id', '=', event.aggregate_id)
    .where('a.state', '=', 'OPEN')
    .where('v.decision', 'is', null)
    .execute()
  if (!list.length) return
  const actor = { tenant_id: event.tenant_id, user_id: event.actor_id, trace_id: event.correlation_id }
  await notify(tx, actor, list[0]!.issue_id, event.id, 'APPROVAL', new Set(list.map((r) => r.user_id)))
}

export function notifyChangeReview(tx: Tx, ctx: Context, issueId: string, eventId: string, ids: string[]) {
  return notify(tx, ctx, issueId, eventId, 'APPROVAL', new Set(ids))
}

export function notifyAssignment(
  tx: Tx,
  ctx: Context,
  issueId: string,
  eventId: string,
  assigneeId: string | null,
) {
  return notify(tx, ctx, issueId, eventId, 'ASSIGNED', new Set(assigneeId ? [assigneeId] : []))
}
export function notifyMentions(tx: Tx, ctx: Context, issueId: string, eventId: string, body: string) {
  return notify(tx, ctx, issueId, eventId, 'MENTIONED', mentioned(body))
}

export function announceRule(
  tx: Tx,
  actor: Context,
  issueId: string,
  recipient: string,
  message: string,
  eventId: string,
) {
  return notify(tx, actor, issueId, eventId, 'WORKFLOW', new Set([recipient]), message)
}

async function scheduleChannels(tx: Tx, id: string) {
  const consumers = ['journal']
  const item = await tx
    .selectFrom('notifications as n')
    .innerJoin('users as u', 'u.id', 'n.user_id')
    .leftJoin('push_subscriptions as p', 'p.user_id', 'u.id')
    .selectAll('n')
    .select(['p.id as device', 'u.preferences', 'u.email_verified_at'])
    .where('n.id', '=', id)
    .where('n.channel', '=', 'IN_APP')
    .executeTakeFirstOrThrow()
  const enabled: Array<'PUSH' | 'EMAIL'> = []
  if (item.preferences.email === true && item.email_verified_at) enabled.push('EMAIL')
  if (item.device) enabled.push('PUSH')
  if (enabled.length) {
    const rows = await tx
      .insertInto('notifications')
      .values(
        enabled.map((channel) => ({
          tenant_id: item.tenant_id,
          user_id: item.user_id,
          actor_id: item.actor_id,
          issue_id: item.issue_id,
          kind: item.kind,
          comment_id: item.comment_id,
          event_id: item.event_id,
          channel,
          device_id: channel === 'PUSH' ? item.device : null,
        })),
      )
      .onConflict((c) => c.doNothing())
      .returning('channel')
      .execute()
    for (const row of rows) consumers.push(row.channel === 'PUSH' ? 'notice-push' : 'notice-email')
  }
  return consumers
}

function inbox(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('notifications as n')
    .innerJoin('issues as i', 'i.id', 'n.issue_id')
    .innerJoin('users as u', 'u.id', 'n.actor_id')
    .where('n.user_id', '=', ctx.user_id)
    .where('n.channel', '=', 'IN_APP')
    .where(issueVisible(ctx))
    .where(ruleMessageVisible(ctx))
    .where(incidentNoticeVisible())
    .where(changeNoticeVisible())
    .where(
      sql<boolean>`(n.comment_id IS NULL OR EXISTS (
      SELECT 1 FROM public.comments c WHERE c.tenant_id=n.tenant_id AND c.issue_id=n.issue_id
        AND c.id=n.comment_id AND ${commentVisible(ctx)} AND c.deleted_at IS NULL
    ))`,
    )
    .select([
      'n.id',
      'n.issue_id',
      'n.user_id',
      'n.actor_id',
      'n.version',
      'n.read',
      'n.kind',
      'n.message',
      sql<NotificationItem['incident'] | null>`case when n.kind='INCIDENT' then (
        select jsonb_build_object('project_key',p.key,'service_id',d.service_id,'incident_id',d.id)
        from public.incident_details d join public.projects p on p.tenant_id=d.tenant_id and p.id=d.project_id
        where d.tenant_id=n.tenant_id and d.issue_id=n.issue_id) end`.as('incident'),
      sql<NotificationItem['change'] | null>`case when n.kind='APPROVAL' then (
        select jsonb_build_object('project_key',p.key,'service_id',w.service_id,'change_id',w.id)
        from public.outbox_events e
        join public.change_windows w on w.tenant_id=e.tenant_id and w.id=e.aggregate_id
        join public.projects p on p.tenant_id=w.tenant_id and p.id=w.project_id
        where e.tenant_id=n.tenant_id and e.id=n.event_id and w.issue_id=n.issue_id
          and e.aggregate_type='change_window' and e.event_type='change.review_requested') end`.as('change'),
      'i.key',
      'i.summary',
      'u.name',
      sql<string>`to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('created_at'),
    ])
}

type InboxRow = Awaited<ReturnType<ReturnType<typeof inbox>['executeTakeFirstOrThrow']>>
function notification(row: InboxRow): NotificationItem {
  return {
    id: row.id,
    version: Number(row.version),
    read: row.read,
    kind: row.kind,
    ...(row.message ? { message: row.message } : {}),
    ...(row.incident ? { incident: row.incident } : {}),
    ...(row.change ? { change: row.change } : {}),
    created_at: row.created_at,
    issue: { id: row.issue_id, key: row.key, summary: row.summary },
    actor: { id: row.actor_id, name: row.name },
  }
}

export async function requireNotification(tx: Tx, ctx: Context, id: string) {
  const row = await inbox(tx, ctx).where('n.id', '=', id).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return row
}

export async function listNotifications(
  tx: Tx,
  ctx: Context,
  secret: string,
  params: {
    unread_only?: boolean
    limit?: number
    cursor?: string
  } = {},
): Promise<Page<NotificationItem>> {
  const page = paging(ctx, secret, 'notifications', params)
  const cursor = page.position<{ at: string; id: string }>()
  let rows = inbox(tx, ctx)
  if (params.unread_only) rows = rows.where('n.read', '=', false)
  if (cursor)
    rows = rows.where(sql<boolean>`(n.created_at,n.id)<(${cursor.at}::timestamptz,${cursor.id}::uuid)`)
  const result = await rows
    .orderBy('n.created_at', 'desc')
    .orderBy('n.id', 'desc')
    .limit(page.size + 1)
    .execute()
  return page.finish(result.map(notification), (row) => ({ at: row.created_at, id: row.id }))
}

export async function readNotification(
  tx: Tx,
  ctx: Context,
  id: string,
  read: boolean,
  version?: number,
): Promise<NotificationItem> {
  const row = await inbox(tx, ctx).where('n.id', '=', id).forUpdate('n').executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  checkVersion(row.version, version)
  if (row.read === read) return notification(row)
  const changed = await tx
    .updateTable('notifications')
    .set({
      read,
      updated_at: sql<Date>`clock_timestamp()`,
      version: sql<string>`version+1`,
    })
    .where('id', '=', id)
    .returning('version')
    .executeTakeFirstOrThrow()
  await signal(tx, ctx, id, changed.version)
  return notification({ ...row, read, version: changed.version })
}
