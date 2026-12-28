import { adapters } from '../../../packages/adapters/src/provider-adapters.js'
import type { Mailer } from '../../../packages/adapters/src/mail.js'
import type { PushSender } from '../../../packages/adapters/src/web-push.js'
import { withTenant, type Db } from '../../../packages/db/src/index.js'
import { DeliveryError, DeferDelivery, type DeliveryHandler } from './delivery.js'

export function channelHandlers(
  db: Db,
  origin: string,
  mail: Mailer,
  push: PushSender,
  clock = () => new Date(),
): Record<string, DeliveryHandler> {
  const adapter = (channel: 'EMAIL' | 'PUSH'): DeliveryHandler => ({
    kind: 'external',
    deduplicates: false,
    async run({ event, deliveryId, signal }) {
      const tenant = event.tenant_id
      const prepared = await withTenant(db, tenant, (tx) =>
        adapters[channel === 'EMAIL' ? 'SMTP' : 'PUSH'].validate(tx, event, channel, clock()),
      ).catch(() => {
        throw new DeliveryError('NOT_SENT')
      })
      if (!prepared) return
      if (prepared.kind === 'DEFER') throw new DeferDelivery(prepared.until)
      if (signal.aborted) throw new DeliveryError('NOT_SENT')
      const { title, body, url } = prepared
      if (prepared.kind === 'EMAIL') {
        try {
          await adapters.SMTP.execute(mail, {
            id: deliveryId,
            to: prepared.to,
            subject: title,
            text: body + '\n\n' + new URL(url, origin).href,
          })
        } catch (error) {
          if (
            error instanceof Error &&
            'code' in error &&
            ['ECONNECTION', 'EDNS', 'ECONNREFUSED'].includes(String(error.code))
          )
            throw new DeliveryError('NOT_SENT')
          if (error instanceof Error && 'responseCode' in error) {
            const code = Number(error.responseCode)
            if (code >= 400 && code < 500) throw new DeliveryError('NOT_SENT')
            if (code >= 500 && code < 600) throw new DeliveryError('VALIDATION_ERROR')
          }
          throw new DeliveryError('UNCERTAIN')
        }
        return
      }
      const { id, secret } = prepared
      const status = await adapters.PUSH.execute(push, {
        tenant,
        id,
        secret,
        title,
        body,
        url,
        tag: deliveryId,
      })
      if (status === 404 || status === 410) {
        // A replaced endpoint has a different UUID and must not be revoked.
        await withTenant(db, tenant, (tx) =>
          tx.deleteFrom('push_subscriptions').where('id', '=', id).execute(),
        )
        return
      }
      return { status }
    },
  })
  return {
    'notice-push': adapter('PUSH'),
    'notice-email': adapter('EMAIL'),
    'digest-email': adapter('EMAIL'),
  }
}
