import push from 'web-push'
import { pushInput, type BrowserSubscription } from '../../contracts/src/channels.js'
import { Problem } from '../../domain/src/errors.js'
import type { Config } from './config.js'
import { masterKey, openSecrets, sealSecrets } from './integration-security.js'

function details(config: Config) {
  if (!config.VAPID_PRIVATE_KEY || !config.VAPID_PUBLIC_KEY) throw new Problem('DEPENDENCY_UNAVAILABLE')
  return {
    subject: 'mailto:' + config.MAIL_FROM,
    publicKey: config.VAPID_PUBLIC_KEY,
    privateKey: config.VAPID_PRIVATE_KEY,
  }
}

export function storeDevice(config: Config, tenant: string, id: string, data: BrowserSubscription) {
  const { endpoint, keys } = pushInput.parse(data)
  const vapidDetails = details(config)
  // The standard library validates both client key material and server credentials.
  try {
    push.generateRequestDetails({ endpoint, keys }, '{}', { vapidDetails })
  } catch {
    throw new Problem('VALIDATION_ERROR')
  }
  return sealSecrets(masterKey(config), tenant, 'push:' + id, {
    endpoint,
    signing_secret: keys.auth,
    access_token: keys.p256dh,
  })
}

export type PushMessage = {
  tenant: string
  id: string
  secret: string
  title: string
  body: string
  url: string
  tag: string
}
export type PushSender = (message: PushMessage) => Promise<number>

export function browserPush(config: Config): PushSender {
  return async ({ tenant, id, secret, title, body, url, tag }) => {
    const stored = openSecrets(masterKey(config), tenant, 'push:' + id, secret)
    const device = pushInput.parse({
      endpoint: stored.endpoint,
      keys: { auth: stored.signing_secret, p256dh: stored.access_token },
    })
    try {
      const response = await push.sendNotification(device, JSON.stringify({ title, body, url, tag }), {
        TTL: 3600,
        timeout: 10000,
        vapidDetails: details(config),
      })
      return response.statusCode
    } catch (error) {
      if (error instanceof push.WebPushError && error.statusCode) return error.statusCode
      throw error
    }
  }
}
