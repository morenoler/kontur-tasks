import { adapters } from '../../../packages/adapters/src/provider-adapters.js'
import { providerHandler } from './provider-actions.js'
import type { ProviderTransport } from '../../../packages/adapters/src/provider-requests.js'
import { sql } from 'kysely'
import { withTenant, type Db } from '../../../packages/db/src/index.js'
import type { Config } from '../../../packages/adapters/src/config.js'
import {
  integrationVault,
  signWebhook,
  type HookTransport,
} from '../../../packages/adapters/src/integration-security.js'
import { activeContext } from '../../../packages/domain/src/context.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { validateHttpAction } from '../../../packages/domain/src/integration-actions.js'
import { expandWebhooks, hookTarget } from '../../../packages/domain/src/integration-hooks.js'
import { activeConnection, integrationCredentials } from '../../../packages/domain/src/integrations.js'
import { DeliveryError, type DeliveryHandler, type DeliveryContext } from './delivery.js'

async function prepare(db: Db, config: Config, delivery: DeliveryContext) {
  const vault = integrationVault(config)
  const { event, deliveryId } = delivery
  return withTenant(db, event.tenant_id, async (tx) => {
    const row = await tx
      .selectFrom('integration_dispatches')
      .selectAll()
      .where('delivery_id', '=', deliveryId)
      .where('id', '=', event.aggregate_id)
      .executeTakeFirst()
    if (!row) throw new Problem('NOT_FOUND')
    const ctx = await activeContext(tx, {
      tenant_id: event.tenant_id,
      user_id: row.subject_id,
      trace_id: event.correlation_id,
    })
    await validateHttpAction(tx, ctx, row.connection_id, row.project_id, row.issue_id ?? undefined)
    const connection = await activeConnection(tx, row.connection_id, 'send')
    if (row.subscription_id && row.source_event_id) {
      const hook = await tx
        .selectFrom('webhook_subscriptions')
        .selectAll()
        .where('id', '=', row.subscription_id)
        .where('active', '=', true)
        .forShare()
        .executeTakeFirst()
      if (!hook) throw new Problem('NOT_FOUND')
      const source = await tx
        .selectFrom('outbox_events')
        .selectAll()
        .where('id', '=', row.source_event_id)
        .executeTakeFirstOrThrow()
      const target = await hookTarget(tx, ctx, hook, source)
      if (target.project_id !== row.project_id || target.issue_id !== (row.issue_id ?? undefined))
        throw new Problem('FORBIDDEN')
    }
    const credentials = await integrationCredentials(tx, vault, connection)
    if (!credentials.endpoint) throw new Problem('FORBIDDEN')
    const url = vault.endpoint(credentials.endpoint)
    const body = Buffer.from(JSON.stringify(row.body), 'utf8'),
      timestamp = Math.floor(Date.now() / 1000)
    const headers = {
      'X-Delivery-Id': deliveryId,
      'X-Timestamp': String(timestamp),
      'X-Signature': signWebhook(credentials.signing_secret, body, timestamp),
    }
    return { message: { url, body, headers, signal: delivery.signal }, connectionId: connection.id }
  })
}

async function logAttempt(
  db: Db,
  context: DeliveryContext,
  status: number | null,
  code: string,
  successId?: string,
) {
  return withTenant(db, context.event.tenant_id, async (tx) => {
    await tx
      .insertInto('integration_attempts')
      .values({
        tenant_id: context.event.tenant_id,
        delivery_id: context.deliveryId,
        attempt: context.attempt,
        status,
        code,
      })
      .execute()
    if (successId)
      await tx
        .updateTable('connections')
        .set({ last_sync_at: sql<Date>`clock_timestamp()` })
        .where('id', '=', successId)
        .where('state', '=', 'ACTIVE')
        .execute()
  })
}

async function deliver(db: Db, config: Config, transport: HookTransport, context: DeliveryContext) {
  let sent = false
  try {
    const { message, connectionId } = await prepare(db, config, context)
    sent = true
    const response = await transport(message)
    const ok = response.status >= 200 && response.status < 300
    await logAttempt(
      db,
      context,
      response.status,
      ok ? 'ACCEPTED' : 'HTTP_' + response.status,
      ok ? connectionId : undefined,
    )
    return response
  } catch (e) {
    const permanent = e instanceof Problem && e.status < 500
    const notSent =
      !sent ||
      (e instanceof Error &&
        'code' in e &&
        ['EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'].includes(String(e.code)))
    const code = permanent ? 'VALIDATION_ERROR' : notSent ? 'NOT_SENT' : 'UNCERTAIN'
    await logAttempt(db, context, null, code)
    throw new DeliveryError(code)
  }
}

export function integrationHandlers(
  db: Db,
  config: Config,
  transport: HookTransport = adapters.WEBHOOK.execute,
  provider?: ProviderTransport,
): Record<string, DeliveryHandler> {
  return {
    'provider-action': providerHandler(db, config, provider),
    'webhook-expand': { kind: 'local', run: (tx, context) => expandWebhooks(tx, context.event) },
    // Arbitrary remote endpoints need not deduplicate. A transport timeout
    // after sending the bytes is reconciled explicitly, unlike an HTTP 503.
    'webhook-send': {
      kind: 'external',
      deduplicates: false,
      run: (context) => deliver(db, config, transport, context),
    },
  }
}
