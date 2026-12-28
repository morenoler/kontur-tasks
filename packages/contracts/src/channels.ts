import { z } from 'zod'
import { type Operation, tenant, id, version, dateTime, exampleId, errorCase } from './base.js'

const hosts = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
])
export const pushEndpoint = z
  .string()
  .max(2048)
  .refine((raw) => {
    try {
      const url = new URL(raw)
      return (
        url.protocol === 'https:' &&
        !url.port &&
        !url.username &&
        !url.password &&
        !url.hash &&
        url.pathname.length > 1 &&
        (hosts.has(url.hostname) || /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname))
      )
    } catch {
      return false
    }
  })
export const pushInput = z.strictObject({
  endpoint: pushEndpoint,
  keys: z.strictObject({
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
    p256dh: z.string().regex(/^B[A-Za-z0-9_-]{86}$/),
  }),
})
export type BrowserSubscription = z.infer<typeof pushInput>
const state = z.strictObject({ id, version, created_at: dateTime })
const path = tenant + '/push-subscription'
const result = { id: exampleId, version: 1, created_at: '2026-01-01T10:00:00Z' }
export const channelOperations: Operation[] = [
  {
    id: 'push.get',
    method: 'GET',
    path,
    scope: 'organization',
    summary: 'Узнать доступность Web Push и состояние личной подписки',
    response: z.strictObject({ public_key: z.string().nullable(), subscription: state.nullable() }),
    examples: [{ result: { public_key: null, subscription: null } }, errorCase(404, 'NOT_FOUND')],
  },
  {
    id: 'push.subscribe',
    method: 'POST',
    path,
    scope: 'organization',
    summary: 'Разрешить уведомления на этом устройстве вместо прежнего',
    request: pushInput,
    response: state,
    status: 201,
    examples: [
      {
        body: {
          endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/example',
          keys: { auth: 'a'.repeat(22), p256dh: 'B' + 'x'.repeat(86) },
        },
        result,
      },
      errorCase(422, 'VALIDATION_ERROR'),
    ],
  },
  {
    id: 'push.unsubscribe',
    method: 'DELETE',
    path: path + '/{id}',
    scope: 'organization',
    summary: 'Отозвать подписку на Web Push',
    match: true,
    status: 204,
    examples: [{ status: 204 }, errorCase(412, 'STALE_VERSION')],
  },
]
