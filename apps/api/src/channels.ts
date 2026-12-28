import { randomUUID } from 'node:crypto'
import { storeDevice } from '../../../packages/adapters/src/web-push.js'
import type { BrowserSubscription } from '../../../packages/contracts/src/channels.js'
import { adapters } from '../../../packages/adapters/src/provider-adapters.js'
import type { Routes } from './http.js'

export function registerChannels(routes: Routes) {
  const config = routes.services.config
  routes.tenant('push.get', async ({ tx, actor }) => ({
    public_key: config.local || config.INTEGRATION_MASTER_KEY ? (config.VAPID_PUBLIC_KEY ?? null) : null,
    subscription: await adapters.PUSH.health(tx, actor),
  }))
  routes.tenant('push.subscribe', ({ tx, actor, body }) => {
    const id = randomUUID()
    return adapters.PUSH.authorize(
      tx,
      actor,
      id,
      storeDevice(config, actor.tenant_id, id, body as BrowserSubscription),
    )
  })
  routes.tenant('push.unsubscribe', async ({ tx, actor, version, params }) => {
    await adapters.PUSH.revoke(tx, actor, params.id!, version)
  })
}
