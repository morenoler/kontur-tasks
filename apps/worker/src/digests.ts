import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { listActiveTenantIds, withTenant, type Db, type Tx } from '../../../packages/db/src/index.js'
import { activeContext } from '../../../packages/domain/src/context.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { emitEvent } from '../../../packages/domain/src/events.js'
import { getFilter } from '../../../packages/domain/src/filters.js'
import { selectedIssues } from '../../../packages/domain/src/search.js'
import { nextOccurrence } from '../../../packages/domain/src/subscriptions.js'

async function deliverOne(tx: Tx, tenant_id: string, now: Date) {
  const row = await tx
    .selectFrom('filter_subscriptions as s')
    .innerJoin('filters as saved', 'saved.id', 's.filter_id')
    .innerJoin('tenants as t', 't.id', 's.tenant_id')
    .where('t.state', '=', 'ACTIVE')
    .where(sql<boolean>`public.module_enabled(s.tenant_id,'CHANNELS')`)
    .selectAll('s')
    .where('s.next_at', '<=', now)
    .orderBy('s.next_at')
    .orderBy('s.id')
    .limit(1)
    .forShare('t')
    .forUpdate(['s', 'saved'])
    .skipLocked()
    .executeTakeFirst()
  if (!row) return false
  // The technical cursor and delivery commit together. Coalesce missed runs
  // into one current evaluation, using the time zone on this subscription.
  await tx
    .updateTable('filter_subscriptions')
    .set({ next_at: nextOccurrence(row, now) })
    .where('id', '=', row.id)
    .execute()
  const { recipient_id } = row
  const trace_id = randomUUID()
  let issue_ids: string[]
  try {
    const receiver = await activeContext(tx, { tenant_id, user_id: recipient_id, trace_id })
    if (receiver.role === 'customer') return true
    const actor = { ...receiver, timezone: row.timezone }
    const filter = await getFilter(tx, actor, row.filter_id)
    const query = await selectedIssues(tx, actor, filter.jql, now.toISOString())
    const result = await sql<{
      id: string
    }>`select id from (${query}) ranked order by position limit 200`.execute(tx)
    issue_ids = result.rows.map((item) => item.id)
  } catch (e) {
    // A revoked or unresolvable predicate must never fall back to all issues.
    if (e instanceof Problem && ['NOT_FOUND', 'VALIDATION_ERROR'].includes(e.code)) return true
    throw e
  }
  if (!issue_ids.length && !row.send_empty) return true
  const digest = await tx
    .insertInto('filter_digests')
    .values({ tenant_id, recipient_id, subscription_id: row.id, scheduled_at: row.next_at, issue_ids })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  const recipient = await tx
    .selectFrom('users')
    .select(['preferences', 'email_verified_at'])
    .where('id', '=', recipient_id)
    .executeTakeFirstOrThrow()
  const consumers =
    recipient.preferences.email === true && recipient.email_verified_at
      ? ['journal', 'digest-email']
      : ['journal']
  await emitEvent(
    tx,
    {
      tenant_id,
      actor_id: null,
      event_type: 'digest.created',
      aggregate_type: 'digest',
      aggregate_id: digest.id,
      aggregate_version: digest.version,
      correlation_id: trace_id,
    },
    consumers,
  )
  return true
}

export async function deliverDigests(db: Db, now = new Date(), signal?: AbortSignal) {
  let done = 0
  for (const tenant of await listActiveTenantIds(db)) {
    for (let i = 0; i < 8 && !signal?.aborted; i++) {
      const delivered = await withTenant(db, tenant, (tx) => deliverOne(tx, tenant, now))
      if (!delivered) break
      done++
    }
  }
  return done
}
