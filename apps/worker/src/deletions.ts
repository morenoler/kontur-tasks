import { sql } from 'kysely'
import { listActiveTenantIds, withTenant, type Db } from '../../../packages/db/src/index.js'

// One operation per tenant and transaction. The database owns both the
// expiry check and the final-deletion record, including after a worker crash.
export async function purgeIssues(db: Db, signal?: AbortSignal) {
  let count = 0
  for (const tenant of await listActiveTenantIds(db)) {
    if (signal?.aborted) break
    const result = await withTenant(db, tenant, (tx) =>
      sql<{ count: number }>`select public.purge_next_issue() as count`.execute(tx),
    )
    count += result.rows[0]!.count
  }
  return count
}
