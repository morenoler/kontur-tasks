import { randomUUID } from 'node:crypto'
import { createDb, isDbReady } from '../packages/db/src/index.js'
import { inspectDelivery, resolveDelivery, type Resolution } from '../packages/domain/src/events.js'
import { Problem } from '../packages/domain/src/errors.js'

async function execute() {
  const [tenantId, deliveryId, actorId, action = 'retry', ...extra] = process.argv.slice(2)
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
  if (
    !tenantId ||
    !deliveryId ||
    !actorId ||
    extra.length ||
    ![tenantId, deliveryId, actorId].every((value) => uuid.test(value)) ||
    !['status', 'retry', 'confirmed-delivered', 'confirmed-not-delivered'].includes(action)
  ) {
    console.error(
      'retry-delivery.ts <tenantId> <deliveryId> <actorId> [status|retry|confirmed-delivered|confirmed-not-delivered]',
    )
    process.exitCode = 2
    return
  }
  if (!process.env.DATABASE_URL) throw new Problem('DEPENDENCY_UNAVAILABLE')
  const db = createDb(process.env.DATABASE_URL)
  try {
    if (!(await isDbReady(db))) throw new Problem('DEPENDENCY_UNAVAILABLE')
    const trace_id = randomUUID()
    const subject = { tenant_id: tenantId, user_id: actorId, trace_id }
    if (action === 'status' || action === 'retry') {
      const current = await inspectDelivery(db, subject, deliveryId)
      if (action === 'status') {
        console.log(JSON.stringify(current))
        return
      }
      if (current.requires_reconciliation) {
        console.error('UNKNOWN. Сначала сверьте доставку с получателем по delivery_id.')
        process.exitCode = 1
        return
      }
    }
    const state = await resolveDelivery(db, subject, deliveryId, action as Resolution)
    console.log(JSON.stringify({ delivery_id: deliveryId, state, trace_id }))
  } finally {
    await db.destroy()
  }
}

try {
  await execute()
} catch (error) {
  console.error(error instanceof Problem ? error.code : 'DELIVERY_RECOVERY_FAILED')
  process.exitCode = 1
}
