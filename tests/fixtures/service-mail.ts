import type { serviceFixture } from './service.js'
import { smoke } from './api.js'
import { channelHandlers } from '../../apps/worker/src/channels.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import type { Message } from '../../packages/adapters/src/mail.js'
import { sql } from 'kysely'
type Fixture = Awaited<ReturnType<typeof serviceFixture>>
export async function mailTest(f: Fixture) {
  const mail: Message[] = []
  const settings = (prefs: Record<string, unknown>) =>
    f.run(smoke.anna, async (tx) => {
      await sql`UPDATE public.users SET preferences=${JSON.stringify(prefs)}::jsonb,timezone='UTC' WHERE id IN(${f.customer_id}::uuid,${f.second_id}::uuid)`.execute(
        tx,
      )
    })
  const send = (hour = 12) =>
    drainOnce(f.db, {
      tenantId: smoke.north,
      maxPerTenant: 100,
      handlers: channelHandlers(
        f.db,
        f.config.WEB_ORIGIN,
        async (m) => {
          mail.push(m)
        },
        async () => 201,
        () => new Date(Date.UTC(2035, 0, 1, hour)),
      ),
    })
  await settings({ email: true })
  return { mail, settings, send }
}
