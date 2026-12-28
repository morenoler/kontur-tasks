import { adapters } from '../../../packages/adapters/src/provider-adapters.js'
import { loadNotification } from '../../../packages/domain/src/chat.js'
import { sql } from 'kysely'
import { withTenant, type Db } from '../../../packages/db/src/index.js'
import type { Config } from '../../../packages/adapters/src/config.js'
import { integrationVault } from '../../../packages/adapters/src/integration-security.js'
import {
  createProviderTransport,
  type ProviderAction,
  type ProviderTransport,
} from '../../../packages/adapters/src/provider-requests.js'
import { activeContext } from '../../../packages/domain/src/context.js'
import { changedAt } from '../../../packages/domain/src/integrations.js'
import { loadDraft } from '../../../packages/domain/src/release-notes.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { DeliveryError, type DeliveryHandler } from './delivery.js'

export function providerHandler(
  db: Db,
  config: Config,
  transport: ProviderTransport = createProviderTransport(),
): DeliveryHandler {
  const vault = integrationVault(config)
  return {
    kind: 'external',
    deduplicates: false,
    run: async (context) => {
      const { deliveryId, event, signal } = context
      let sent = false
      try {
        const prepared = await withTenant(db, event.tenant_id, async (tx) => {
          const row = await tx
            .selectFrom('provider_deliveries')
            .selectAll()
            .where('delivery_id', '=', deliveryId)
            .where('id', '=', event.aggregate_id)
            .executeTakeFirstOrThrow()
          const ctx = await activeContext(tx, {
            tenant_id: event.tenant_id,
            user_id: row.actor_id,
            trace_id: event.correlation_id,
          })
          let action: ProviderAction
          if (row.operation === 'DRAFT' && row.preview_id) {
            const draft = await loadDraft(tx, ctx, vault, row.preview_id)
            action = {
              provider: 'CONFLUENCE',
              destination: draft.space,
              auth: draft.auth,
              title: draft.title,
              content: draft.file.content,
              format: draft.file.format,
            }
          } else if (row.operation === 'NOTIFY' && row.issue_id) {
            const notification = await loadNotification(tx, ctx, vault, row.issue_id, {
              connection_id: row.connection_id,
              destination: row.destination,
            })
            if (notification.project_id !== row.project_id) throw new Problem('FORBIDDEN')
            action = notification.action
          } else throw new Problem('VALIDATION_ERROR')
          return { id: row.id, connection: row.connection_id, action }
        })
        sent = true
        const response = await adapters[prepared.action.provider].execute(
          transport,
          prepared.action,
          deliveryId,
          signal,
        )
        if (response.status >= 200 && response.status < 300) {
          if (prepared.action.provider === 'CONFLUENCE' && !response.url) throw new DeliveryError('UNCERTAIN')
          await withTenant(db, event.tenant_id, async (tx) => {
            await tx
              .updateTable('provider_deliveries')
              .set({ ...changedAt, result_url: response.url ?? null })
              .where('id', '=', prepared.id)
              .execute()
            await tx
              .updateTable('connections')
              .set({ last_sync_at: sql<Date>`clock_timestamp()` })
              .where('id', '=', prepared.connection)
              .where('state', '=', 'ACTIVE')
              .execute()
          })
        }
        return { status: response.status }
      } catch (e) {
        if (e instanceof Problem && e.status < 500) throw new DeliveryError('VALIDATION_ERROR')
        throw new DeliveryError(sent ? 'UNCERTAIN' : 'NOT_SENT')
      }
    },
  }
}
