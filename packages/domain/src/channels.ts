import { portalMail } from './service-notices.js'
import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/comments-schema.js'
import type { Context } from './context.js'
import { activeContext } from './context.js'
import { audit } from './audit.js'
import { checkVersion, Problem } from './errors.js'
import { announceRule, notificationPreference, requireNotification } from './notifications.js'
import { requireIssue } from './permissions.js'
import { getDigest } from './subscriptions.js'
import { quietUntil, type SilentPeriod } from './quiet-hours.js'
import type { StoredEvent } from './events.js'

export async function notifyFromRule(
  tx: Tx,
  actor: Context,
  issueId: string,
  recipientId: string,
  message: string,
  eventId: string,
) {
  const text = message.trim()
  if (!text || [...text].length > 2048 || text.includes('\u0000')) throw new Problem('VALIDATION_ERROR')
  await requireIssue(tx, actor, issueId)
  await requireIssue(tx, { tenant_id: actor.tenant_id, user_id: recipientId }, issueId)
  return announceRule(tx, actor, issueId, recipientId, text, eventId)
}

function summary(row: { id: string; version: string; created_at: Date }) {
  return { id: row.id, version: Number(row.version), created_at: row.created_at.toISOString() }
}
export async function pushSubscription(tx: Tx, actor: Context) {
  const row = await tx
    .selectFrom('push_subscriptions')
    .select(['id', 'version', 'created_at'])
    .where('user_id', '=', actor.user_id)
    .executeTakeFirst()
  return row ? summary(row) : null
}
export async function subscribePush(tx: Tx, actor: Context, id: string, encrypted_subscription: string) {
  const data = { id, tenant_id: actor.tenant_id, user_id: actor.user_id, encrypted_subscription }
  const now = new Date()
  const row = await tx
    .insertInto('push_subscriptions')
    .values(data)
    .onConflict((c) =>
      c
        .columns(['tenant_id', 'user_id'])
        .doUpdateSet({ id, encrypted_subscription, created_at: now, updated_at: now, version: 1 }),
    )
    .returning(['id', 'version', 'created_at'])
    .executeTakeFirstOrThrow()
  await audit(tx, actor, { action: 'push.subscribed', target_type: 'push_subscription', target_id: id })
  return summary(row)
}
export async function unsubscribePush(tx: Tx, actor: Context, id: string, version?: number) {
  const row = await tx
    .selectFrom('push_subscriptions')
    .select('version')
    .where('user_id', '=', actor.user_id)
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  checkVersion(row.version, version)
  await tx.deleteFrom('push_subscriptions').where('id', '=', id).execute()
  await audit(tx, actor, { action: 'push.unsubscribed', target_type: 'push_subscription', target_id: id })
}
type ChannelContent = {
  title: string
  body: string
  url: string
} & ({ kind: 'PUSH'; id: string; secret: string } | { kind: 'EMAIL'; to: string })
type ChannelDecision = ChannelContent | { kind: 'DEFER'; until: Date } | null

async function resolve(
  tx: Tx,
  event: StoredEvent,
  channel: 'EMAIL' | 'PUSH',
  now: Date,
): Promise<ChannelDecision> {
  if (event.aggregate_type === 'portal_notice' && event.event_type === 'portal_notice.created')
    return channel === 'EMAIL' ? portalMail(tx, event, now) : null
  const digest = event.aggregate_type === 'digest' && event.event_type === 'digest.created'
  if (!digest && (event.aggregate_type !== 'notification' || event.event_type !== 'notification.created'))
    return null
  const tenant_id = event.tenant_id
  let recipient: string | undefined
  if (digest) {
    if (channel !== 'EMAIL') return null
    recipient = (
      await tx
        .selectFrom('filter_digests')
        .select('recipient_id')
        .where('id', '=', event.aggregate_id)
        .executeTakeFirst()
    )?.recipient_id
  } else {
    recipient = (
      await tx
        .selectFrom('notifications')
        .select('user_id')
        .where('id', '=', event.aggregate_id)
        .where('channel', '=', 'IN_APP')
        .executeTakeFirst()
    )?.user_id
  }
  if (!recipient) return null
  const actor = await activeContext(tx, { tenant_id, user_id: recipient, trace_id: event.correlation_id })
  if (actor.role === 'customer') return null
  const u = await tx
    .selectFrom('users')
    .select(['email', 'email_verified_at', 'preferences'])
    .where('id', '=', recipient)
    .executeTakeFirstOrThrow()
  if (channel === 'EMAIL' && (!u.email_verified_at || u.preferences.email !== true)) return null
  const { slug } = await tx
    .selectFrom('tenants')
    .select('slug')
    .where('id', '=', tenant_id)
    .executeTakeFirstOrThrow()
  const prefix = '/t/' + encodeURIComponent(slug)
  const until = quietUntil(now, actor.timezone, u.preferences.quiet_hours as SilentPeriod | undefined)
  const en = actor.locale.startsWith('en')
  if (digest) {
    const data = await getDigest(tx, actor, event.aggregate_id)
    if (until) return { kind: 'DEFER', until }
    return {
      kind: 'EMAIL',
      to: u.email,
      title: (en ? 'Filter digest' : 'Сводка по фильтру') + ' · ' + data.filter_name.replace(/[\r\n]/g, ' '),
      body:
        data.issues.map((i) => i.key + ' · ' + i.summary).join('\n') ||
        (en ? 'No matching issues' : 'По запросу нет задач'),
      url: prefix + '/search?filter_id=' + data.filter_id,
    }
  }
  const item = await requireNotification(tx, actor, event.aggregate_id)
  if (u.preferences[notificationPreference[item.kind]] === false) return null
  const target = await tx
    .selectFrom('notifications as n')
    .innerJoin('notifications as origin', 'origin.event_id', 'n.event_id')
    .select('n.device_id')
    .where('origin.id', '=', item.id)
    .where('n.user_id', '=', recipient)
    .where('n.channel', '=', channel)
    .executeTakeFirst()
  if (!target) return null
  const url = item.change
    ? prefix +
      '/p/' +
      encodeURIComponent(item.change.project_key) +
      '/ops?' +
      new URLSearchParams({ service: item.change.service_id, tab: 'changes', change: item.change.change_id })
    : prefix + '/i/' + encodeURIComponent(item.key)
  if (channel === 'EMAIL') {
    if (until) return { kind: 'DEFER', until }
    const title = (en ? 'Issue update' : 'Изменения задачи') + ' · ' + item.key
    return {
      kind: 'EMAIL',
      to: u.email,
      title,
      body: [item.summary, item.message].filter(Boolean).join('\n'),
      url,
    }
  }
  const device = await tx
    .selectFrom('push_subscriptions')
    .select(['id', 'encrypted_subscription'])
    .where('user_id', '=', recipient)
    .where('id', '=', target.device_id!)
    .executeTakeFirst()
  if (!device) return null
  if (until) return { kind: 'DEFER', until }
  // Keep the content of private tasks off the lock screen.
  return {
    kind: 'PUSH',
    id: device.id,
    secret: device.encrypted_subscription,
    title: en ? 'Kontur Tasks' : 'Контур задач',
    body: en
      ? 'New activity. Open the issue to view details.'
      : 'Есть изменения. Откройте задачу, чтобы посмотреть подробности.',
    url,
  }
}

export async function prepareMessage(
  tx: Tx,
  event: StoredEvent,
  channel: 'EMAIL' | 'PUSH',
  now: Date,
): Promise<ChannelDecision> {
  try {
    return await resolve(tx, event, channel, now)
  } catch (e) {
    if (e instanceof Problem && (e.code === 'FORBIDDEN' || e.code === 'NOT_FOUND')) return null
    throw e
  }
}
