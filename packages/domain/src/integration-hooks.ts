import { retireExtensions } from './extension-access.js'
import { lockAccess, invalidateAccess } from './access.js'
import { visibleDevelopmentObjects } from './development-read.js'
import { sql, type Selectable } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import type { DB, Tx } from '../../db/src/index.js'
import type { Webhook, WebhookInput } from '../../contracts/src/integrations.js'
import { audit } from './audit.js'
import { activeContext, requireManager, type Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import type { StoredEvent } from './events.js'
import { getFilter } from './filters.js'
import { enqueueSubscription } from './integration-actions.js'
import {
  activeConnection,
  changedAt,
  stopDispatches,
  integrationCredentials,
  type IntegrationVault,
  type IntegrationQuery,
} from './integrations.js'
import { paging } from './members.js'
import { commentVisible, issueVisible } from './permissions.js'
import { selectedIssues } from './search.js'

type Subscription = Selectable<DB['webhook_subscriptions']>
function present(row: Subscription): Webhook {
  return {
    id: row.id,
    version: Number(row.version),
    created_at: row.created_at.toISOString(),
    connection_id: row.connection_id,
    ...(row.extension_id ? { extension_id: row.extension_id } : {}),
    events: row.events,
    message_version: row.message_version,
    filter_id: row.filter_id,
    active: row.active,
  }
}

export async function listHooks(tx: Tx, ctx: Context, secret: string, query: IntegrationQuery) {
  requireManager(ctx)
  const page = paging(ctx, secret, 'webhooks', query),
    after = page.position<string>()
  const rows = await tx
    .selectFrom('webhook_subscriptions')
    .selectAll()
    .$if(!!after, (q) => q.where('id', '>', after!))
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(present), (row) => row.id)
}
export async function createHook(
  tx: Tx,
  ctx: Context,
  input: WebhookInput,
  vault: IntegrationVault,
  extensionId?: string,
) {
  requireManager(ctx)
  const connection = await activeConnection(tx, input.connection_id, 'send')
  if (!connection.endpoint_origin) invalid('connection_id', 'MISSING_RECEIVER')
  const { endpoint } = await integrationCredentials(tx, vault, connection)
  if (!endpoint || vault.endpoint(endpoint).origin !== connection.endpoint_origin)
    invalid('connection_id', 'MISSING_RECEIVER')
  if (input.filter_id) await getFilter(tx, ctx, input.filter_id)
  const row = await tx
    .insertInto('webhook_subscriptions')
    .values({
      ...input,
      tenant_id: ctx.tenant_id,
      owner_id: ctx.user_id,
      filter_id: input.filter_id ?? null,
      extension_id: extensionId ?? null,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await audit(tx, ctx, {
    target_type: 'webhook',
    target_id: row.id,
    action: 'webhook.create',
    changes: { connection_id: connection.id, events: input.events },
  })
  return present(row)
}
export async function revokeHook(tx: Tx, ctx: Context, id: string, version?: number) {
  requireManager(ctx)
  await lockAccess(tx, ctx)
  const row = await tx
    .selectFrom('webhook_subscriptions')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  checkVersion(row.version, version)
  if (!row.active) return
  await tx
    .updateTable('webhook_subscriptions')
    .set({ ...changedAt, active: false })
    .where('id', '=', id)
    .execute()
  await stopDispatches(tx, 'subscription_id', id)
  if (row.extension_id) {
    await retireExtensions(tx, ctx, [row.extension_id])
    await invalidateAccess(tx, ctx)
  }
  await audit(tx, ctx, { target_type: 'webhook', target_id: id, action: 'webhook.revoke' })
}

export async function hookDeliveries(
  tx: Tx,
  ctx: Context,
  secret: string,
  id: string,
  query: IntegrationQuery,
) {
  requireManager(ctx)
  const sub = await tx
    .selectFrom('webhook_subscriptions')
    .select('id')
    .where('id', '=', id)
    .executeTakeFirst()
  if (!sub) throw new Problem('NOT_FOUND')
  const page = paging(ctx, secret, 'hook-history:' + id, query),
    after = page.position<string>()
  const rows = await tx
    .selectFrom('integration_dispatches as h')
    .innerJoin('deliveries as d', 'd.id', 'h.delivery_id')
    .select(['d.id', 'd.version', 'd.created_at', 'd.state', 'd.attempt', 'd.error_code'])
    .where('h.subscription_id', '=', id)
    .$if(!!after, (q) => q.where('d.id', '>', after!))
    .orderBy('d.id')
    .limit(page.size + 1)
    .execute()
  const attempts = rows.length
    ? await tx
        .selectFrom('integration_attempts')
        .select(['delivery_id', 'attempt', 'status', 'code', 'created_at'])
        .where(
          'delivery_id',
          'in',
          rows.map((row) => row.id),
        )
        .orderBy('created_at')
        .orderBy('id')
        .execute()
    : []
  return page.finish(
    rows.map((row) => ({
      ...row,
      version: Number(row.version),
      created_at: row.created_at.toISOString(),
      attempts: attempts
        .filter((a) => a.delivery_id === row.id)
        .map((a) => ({ attempt: a.attempt, status: a.status, code: a.code, at: a.created_at.toISOString() })),
    })),
    (row) => row.id,
  )
}

// Subscriptions send only identifier metadata, never internal message text,
// attachments, former field values, or inaccessible issue counts.
export async function hookTarget(tx: Tx, ctx: Context, sub: Subscription, event: StoredEvent) {
  requireManager(ctx)
  if (!sub.active || sub.owner_id !== ctx.user_id) throw new Problem('FORBIDDEN')
  const issueId =
    event.aggregate_type === 'issue'
      ? event.aggregate_id
      : typeof event.payload.issue_id === 'string'
        ? event.payload.issue_id
        : undefined
  let projectId = typeof event.payload.project_id === 'string' ? event.payload.project_id : undefined
  if (issueId) {
    const target = await tx
      .selectFrom('issues as i')
      .select('i.project_id')
      .where('i.id', '=', issueId)
      .where(issueVisible(ctx))
      .executeTakeFirst()
    if (!target || (projectId && target.project_id !== projectId)) throw new Problem('NOT_FOUND')
    projectId = target.project_id
    if (event.aggregate_type === 'comment') {
      const allowed = await tx
        .selectFrom('comments as c')
        .select('c.id')
        .where('c.issue_id', '=', issueId)
        .where('c.id', '=', event.aggregate_id)
        .where('c.deleted_at', 'is', null)
        .where(commentVisible(ctx))
        .executeTakeFirst()
      if (!allowed) throw new Problem('NOT_FOUND')
    }
    if (sub.filter_id) {
      const filter = await getFilter(tx, ctx, sub.filter_id)
      const selected = await selectedIssues(tx, ctx, filter.jql, event.occurred_at.toISOString(), projectId)
      if (
        !(await sql`SELECT 1 FROM (${selected}) choices WHERE id=${issueId}::uuid LIMIT 1`.execute(tx)).rows
          .length
      )
        throw new Problem('NOT_FOUND')
    }
  } else if (sub.filter_id) throw new Problem('NOT_FOUND')
  if (!projectId) throw new Problem('NOT_FOUND')
  if (
    event.aggregate_type === 'dev_object' &&
    !(await visibleDevelopmentObjects(tx, ctx, projectId, [event.aggregate_id])).has(event.aggregate_id)
  )
    throw new Problem('NOT_FOUND')
  return { project_id: projectId, issue_id: issueId }
}

export async function expandWebhooks(tx: Tx, event: StoredEvent) {
  const candidates = await tx
    .selectFrom('webhook_candidates as c')
    .innerJoin('webhook_subscriptions as s', 's.id', 'c.subscription_id')
    .selectAll('s')
    .where('s.active', '=', true)
    .where('c.event_id', '=', event.id)
    .orderBy('s.id')
    .execute()
  for (const sub of candidates) {
    try {
      const ctx = await activeContext(tx, {
        tenant_id: event.tenant_id,
        user_id: sub.owner_id,
        trace_id: event.correlation_id,
      })
      const target = await hookTarget(tx, ctx, sub, event)
      const action =
        event.event_type === 'issue.updated' && !sub.events.includes('issue.updated')
          ? 'issue.assigned'
          : event.event_type
      await enqueueSubscription(tx, ctx, {
        ...target,
        subscription_id: sub.id,
        source_event_id: event.id,
        connection_id: sub.connection_id,
        body: {
          version: sub.message_version,
          event_id: event.id,
          event: action,
          occurred_at: event.occurred_at.toISOString(),
          aggregate_id: event.aggregate_id,
          aggregate_version: Number(event.aggregate_version),
          ...target,
        },
      })
    } catch (e) {
      // A revocation, expired grant or invalidated private JQL affects only its own subscriber.
      if (!(e instanceof Problem) || ![403, 404, 409, 422].includes(e.status)) throw e
    }
  }
  await tx.deleteFrom('webhook_candidates').where('event_id', '=', event.id).execute()
}
