import { listActiveTenantIds, withTenant, type Db } from '../../../packages/db/src/index.js'
import { repeatOne } from '../../../packages/domain/src/recurrence.js'
import { scheduleOne } from '../../../packages/domain/src/rule-queue.js'
import { executeOne } from '../../../packages/domain/src/rule-execution.js'

/** Bound each pass so a busy tenant cannot monopolize the worker or delay
 * channels. Scheduled selection and each rule step commit independently. */
export async function processRules(db: Db, now = new Date(), signal?: AbortSignal): Promise<number> {
  let done = 0
  for (const tenant of await listActiveTenantIds(db)) {
    if (signal?.aborted) break
    const queued = await withTenant(db, tenant, (tx) => scheduleOne(tx, now))
    if (queued) done++
    const repeated = await withTenant(db, tenant, (tx) => repeatOne(tx, tenant, now))
    if (repeated) done++
    for (let i = 0; i < 16 && !signal?.aborted; i++) {
      if (!(await withTenant(db, tenant, (tx) => executeOne(tx, now)))) break
      done++
    }
  }
  return done
}
