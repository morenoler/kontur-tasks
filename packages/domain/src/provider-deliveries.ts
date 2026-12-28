import { randomUUID } from 'node:crypto'
import type {} from '../../db/src/integrations-schema.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { emitEvent } from './events.js'
import { audit } from './audit.js'

type Dispatch = { connection_id: string; project_id: string; destination: string } & (
  | { operation: 'DRAFT'; preview_id: string; issue_id: null }
  | { operation: 'NOTIFY'; issue_id: string; preview_id: null }
)

export async function queueProviderAction(tx: Tx, ctx: Context, command: Dispatch) {
  const tenant_id = ctx.tenant_id,
    id = randomUUID()
  const event = await emitEvent(
    tx,
    {
      tenant_id,
      actor_id: ctx.user_id,
      aggregate_type: 'provider_delivery',
      aggregate_id: id,
      aggregate_version: 1,
      event_type: 'provider.requested',
      correlation_id: ctx.trace_id,
    },
    ['provider-action'],
  )
  const task = await tx
    .selectFrom('deliveries')
    .select('id')
    .where('event_id', '=', event)
    .where('consumer', '=', 'provider-action')
    .executeTakeFirstOrThrow()
  await tx
    .insertInto('provider_deliveries')
    .values({ ...command, id, tenant_id, actor_id: ctx.user_id, delivery_id: task.id })
    .execute()
  await audit(tx, ctx, {
    action: 'provider.requested',
    target_type: 'delivery',
    target_id: task.id,
    changes: { operation: command.operation, connection_id: command.connection_id },
  })
  return task.id
}
