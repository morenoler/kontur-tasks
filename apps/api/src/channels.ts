import { randomUUID } from 'node:crypto'
import { storeDevice } from '../../../packages/adapters/src/web-push.js'
import type { BrowserSubscription } from '../../../packages/contracts/src/channels.js'
import { pushSubscription, subscribePush, unsubscribePush } from '../../../packages/domain/src/channels.js'
import type { Routes } from './http.js'

export function registerChannels(routes: Routes) {
  const config = routes.services.config
  routes.tenant('push.get', async ({ tx, actor }) => ({
    public_key: config.local || config.INTEGRATION_MASTER_KEY ? (config.VAPID_PUBLIC_KEY ?? null) : null,
    subscription: await pushSubscription(tx, actor),
  }))
  routes.tenant('push.subscribe', ({ tx, actor, body }) => {
    const id = randomUUID()
    return subscribePush(tx, actor, id, storeDevice(config, actor.tenant_id, id, body as BrowserSubscription))
  })
  routes.tenant('push.unsubscribe', async ({ tx, actor, version, params }) => {
    await unsubscribePush(tx, actor, params.id!, version)
  })
}
