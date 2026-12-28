import type { DevInput } from '../../contracts/src/development.js'
import type { ChatEvent } from '../../contracts/src/provider-actions.js'
import { ingestDevelopment } from './development.js'
import { consumeChat } from './chat.js'
import { Problem } from './errors.js'
import type { NativeInbound } from './integration-inbound.js'
import type { Service } from './integrations.js'

export type NativeEvent = { delivery_id: string; events: DevInput[] } | ChatEvent | { challenge: string }
type ParseEvent = (service: Service, value: unknown) => NativeEvent | undefined

/** Keep a receipt for the unmodified delivery as well as an idempotency
 * record per object. A push can carry a branch and many independent commits. */
export function providerConsumer(parse: ParseEvent): NativeInbound {
  return async ({ subscription, tx, actor, value, digest }) => {
    const event = parse(subscription, value)
    if (!event || 'challenge' in event) return event
    if ('action' in event) return consumeChat(tx, actor, subscription, event, digest)
    const connection_id = subscription.id,
      external_id = event.delivery_id
    const prior = await tx
      .selectFrom('inbound_events')
      .select(['id', 'digest', 'state'])
      .where('external_id', '=', external_id)
      .where('connection_id', '=', connection_id)
      .executeTakeFirst()
    if (prior) {
      if (prior.digest !== digest) throw new Problem('KEY_REUSED')
      return { id: prior.id, state: prior.state }
    }
    let state: 'APPLIED' | 'IGNORED' = 'IGNORED'
    for (const input of event.events) {
      const result = await ingestDevelopment(tx, actor, connection_id, input)
      if (result.state === 'APPLIED') state = 'APPLIED'
    }
    return tx
      .insertInto('inbound_events')
      .values({ tenant_id: actor.tenant_id, connection_id, external_id, digest, state })
      .returning(['id', 'state'])
      .executeTakeFirstOrThrow()
  }
}
