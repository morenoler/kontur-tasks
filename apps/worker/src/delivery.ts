import { workflowNotice, approvalNotice, audienceNotice } from '../../../packages/domain/src/notifications.js'
import { sql } from 'kysely'
import { listActiveTenantIds, withTenant, type Db, type Tx } from '../../../packages/db/src/index.js'
import { projectJournal, type StoredEvent } from '../../../packages/domain/src/events.js'
import { Problem } from '../../../packages/domain/src/errors.js'

export interface DeliveryContext {
  event: StoredEvent
  consumer: string
  deliveryId: string
  attempt: number
  signal: AbortSignal
}

export type DeliveryHandler =
  | { kind: 'local'; run: (tx: Tx, context: DeliveryContext) => Promise<void> }
  | {
      kind: 'external'
      deduplicates: boolean
      run: (context: DeliveryContext) => Promise<void | { status: number }>
    }

export interface DrainOptions {
  handlers?: Record<string, DeliveryHandler>
  tenantId?: string
  maxPerTenant?: number
  heartbeatMs?: number
  signal?: AbortSignal
}

// Adapters can distinguish an invalid request, a known pre-dispatch failure and an uncertain result.
export class DeliveryError extends Error {
  constructor(readonly reason: 'VALIDATION_ERROR' | 'NOT_SENT' | 'UNCERTAIN') {
    super(reason)
  }
}

// A recipient's quiet hours may change while this message is waiting.
// Postponement happens before a network call and does not spend a retry.
export class DeferDelivery extends Error {
  constructor(readonly until: Date) {
    super('DEFERRED')
  }
}
class LeaseLost extends Error {}
class HttpFailure extends Error {
  constructor(readonly status: number) {
    super('External delivery failed')
  }
}

type Candidate = {
  id: string
  event_id: string
  consumer: string
  state: 'PENDING' | 'PROCESSING'
  attempt: number
  processed: boolean
}

type Lease = Omit<DeliveryContext, 'signal'> & {
  token: string
  handler: DeliveryHandler
}

const retrySeconds = [1, 5, 30, 120, 600] as const
const tick = sql<Date>`clock_timestamp()`
const leaseEnd = sql<Date>`clock_timestamp() + interval '60 seconds'`
const revision = sql<string>`version + 1`

// Lock only one eligible delivery. An earlier unacknowledged event blocks later
// versions for this consumer and aggregate, including when another worker owns it.
async function claim(
  tx: Tx,
  tenantId: string,
  handlers: Map<string, DeliveryHandler>,
): Promise<Lease | 'settled' | null> {
  const { rows } = await sql<Candidate>`
    SELECT d.id, d.event_id, d.consumer, d.state, d.attempt,
           EXISTS (
             SELECT 1 FROM public.processed_events p
             WHERE p.tenant_id = d.tenant_id AND p.consumer = d.consumer AND p.event_id = d.event_id
           ) AS processed
    FROM public.deliveries d
    JOIN public.outbox_events e ON e.tenant_id = d.tenant_id AND e.id = d.event_id
    WHERE d.tenant_id = ${tenantId}::uuid AND d.consumer = ANY(${[...handlers.keys()]}::text[])
      AND CASE
        WHEN d.consumer IN ('notice-email','notice-push','digest-email') THEN public.module_enabled(d.tenant_id,'CHANNELS')
        WHEN d.consumer IN ('webhook-expand','webhook-send','sheet-write','provider-action','extension-webhook')
          THEN public.module_enabled(d.tenant_id,'INTEGRATIONS')
        ELSE true END
      AND EXISTS (SELECT FROM public.tenants t WHERE t.id = d.tenant_id AND t.state = 'ACTIVE')
      AND ((d.state = 'PENDING' AND d.next_at <= now())
        OR (d.state = 'PROCESSING' AND d.lease_until <= now()))
      AND NOT EXISTS (
        SELECT 1 FROM public.outbox_events prior
        JOIN public.deliveries pending ON pending.tenant_id = prior.tenant_id AND pending.event_id = prior.id
        WHERE prior.tenant_id = e.tenant_id AND prior.aggregate_type = e.aggregate_type
          AND prior.aggregate_id = e.aggregate_id
          AND (prior.aggregate_version, prior.event_seq) < (e.aggregate_version, e.event_seq)
          AND pending.consumer = d.consumer AND pending.state <> 'SUCCEEDED'
      )
    ORDER BY coalesce(d.lease_until, d.next_at), d.id
    LIMIT 1 FOR UPDATE OF d SKIP LOCKED
  `.execute(tx)
  const row = rows[0]
  if (!row) return null
  const handler = handlers.get(row.consumer)!
  const uncertain = row.state === 'PROCESSING' && handler.kind === 'external' && !handler.deduplicates
  if (row.processed || uncertain || row.attempt > retrySeconds.length) {
    await tx
      .updateTable('deliveries')
      .set({
        state: row.processed ? 'SUCCEEDED' : uncertain ? 'UNKNOWN' : 'FAILED',
        error_code: row.processed ? null : uncertain ? 'LEASE_EXPIRED_UNCERTAIN' : 'RETRIES_EXHAUSTED',
        lease_token: null,
        lease_until: null,
        version: revision,
        updated_at: tick,
      })
      .where('id', '=', row.id)
      .execute()
    return 'settled'
  }
  const lock = await tx
    .updateTable('deliveries')
    .set({
      state: 'PROCESSING',
      attempt: row.attempt + 1,
      lease_until: leaseEnd,
      lease_token: sql<string>`gen_random_uuid()`,
      error_code: null,
      version: revision,
      updated_at: tick,
    })
    .where('id', '=', row.id)
    .returning(['lease_token', 'attempt'])
    .executeTakeFirstOrThrow()
  const event = await tx
    .selectFrom('outbox_events')
    .selectAll()
    .where('id', '=', row.event_id)
    .executeTakeFirstOrThrow()
  return {
    event,
    handler,
    consumer: row.consumer,
    deliveryId: row.id,
    token: lock.lease_token!,
    attempt: lock.attempt,
  }
}

function owned(tx: Tx, lease: Lease) {
  return tx
    .updateTable('deliveries')
    .where('id', '=', lease.deliveryId)
    .where('state', '=', 'PROCESSING')
    .where('lease_token', '=', lease.token)
    .where('lease_until', '>', tick)
}

async function renew(db: Db, lease: Lease): Promise<boolean> {
  const result = await withTenant(db, lease.event.tenant_id, (tx) =>
    owned(tx, lease)
      .set({ lease_until: leaseEnd, version: revision, updated_at: tick })
      .returning('id')
      .executeTakeFirst(),
  )
  return Boolean(result)
}

type Failure = { state: 'PENDING' | 'FAILED' | 'UNKNOWN'; code: string; delayMs: number }

function classify(error: unknown, lease: Lease): Failure {
  const deduplicates = lease.handler.kind === 'local' || lease.handler.deduplicates
  let code = lease.handler.kind === 'local' ? 'HANDLER_ERROR' : 'NETWORK_ERROR'
  let certain = false
  let permanent = false
  if (error instanceof DeliveryError) {
    code = error.reason
    permanent = error.reason === 'VALIDATION_ERROR'
    certain = error.reason === 'NOT_SENT'
  } else if (error instanceof HttpFailure) {
    certain = true
    code = 'HTTP_' + error.status
    permanent = error.status !== 429 && (error.status < 500 || error.status >= 600)
  } else if (error instanceof Problem && error.status < 500 && error.status !== 429) {
    code = 'VALIDATION_ERROR'
    permanent = true
  } else if (
    lease.handler.kind === 'local' &&
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    /^(22|23)/.test(error.code)
  ) {
    code = 'INVALID_DATA'
    permanent = true
  }
  if (permanent) return { state: 'FAILED', code, delayMs: 0 }
  if (!deduplicates && !certain) return { state: 'UNKNOWN', code, delayMs: 0 }
  const seconds = retrySeconds[lease.attempt - 1]
  if (!seconds) return { state: 'FAILED', code, delayMs: 0 }
  return { state: 'PENDING', code, delayMs: Math.round(seconds * 1000 * (0.9 + Math.random() * 0.2)) }
}

async function commitEffect(tx: Tx, lease: Lease, context: DeliveryContext) {
  const inserted = await tx
    .insertInto('processed_events')
    .values({
      tenant_id: lease.event.tenant_id,
      consumer: lease.consumer,
      event_id: lease.event.id,
    })
    .onConflict((conflict) => conflict.columns(['tenant_id', 'consumer', 'event_id']).doNothing())
    .returning('id')
    .executeTakeFirst()
  if (inserted && lease.handler.kind === 'local') await lease.handler.run(tx, context)
  if (context.signal.aborted) throw new LeaseLost()
  const done = await owned(tx, lease)
    .set({
      state: 'SUCCEEDED',
      error_code: null,
      lease_token: null,
      lease_until: null,
      version: revision,
      updated_at: tick,
    })
    .returning('id')
    .executeTakeFirst()
  // Expiry or a competing worker invalidates all local writes, including the marker.
  if (!done) throw new LeaseLost()
}

async function deliver(db: Db, lease: Lease, heartbeatMs: number) {
  const controller = new AbortController()
  const context: DeliveryContext = {
    event: lease.event,
    deliveryId: lease.deliveryId,
    attempt: lease.attempt,
    consumer: lease.consumer,
    signal: controller.signal,
  }
  const tenant = lease.event.tenant_id
  let renewing: Promise<void> | undefined
  const heartbeat = setInterval(() => {
    if (renewing || controller.signal.aborted) return
    renewing = renew(db, lease)
      .then((ok) => {
        if (!ok) controller.abort()
      })
      .catch(() => controller.abort())
      .finally(() => {
        renewing = undefined
      })
  }, heartbeatMs)
  heartbeat.unref()
  try {
    // The claim is committed before the adapter starts. No transaction spans a network call.
    if (lease.handler.kind === 'external') {
      const result = await lease.handler.run(context)
      if (result && (result.status < 200 || result.status >= 300)) throw new HttpFailure(result.status)
    }
    await withTenant(db, tenant, (tx) => commitEffect(tx, lease, context))
  } catch (error) {
    if (error instanceof LeaseLost || controller.signal.aborted) return
    if (error instanceof DeferDelivery) {
      await withTenant(db, tenant, (tx) =>
        owned(tx, lease)
          .set({
            state: 'PENDING',
            attempt: lease.attempt - 1,
            next_at: error.until,
            lease_token: null,
            lease_until: null,
            error_code: null,
            version: revision,
            updated_at: tick,
          })
          .execute(),
      )
      return
    }
    const failure = classify(error, lease)
    await withTenant(db, tenant, (tx) =>
      owned(tx, lease)
        .set({
          state: failure.state,
          error_code: failure.code,
          lease_token: null,
          lease_until: null,
          next_at: sql<Date>`clock_timestamp() + ${failure.delayMs}::int * interval '1 millisecond'`,
          version: revision,
          updated_at: tick,
        })
        .execute(),
    )
  } finally {
    clearInterval(heartbeat)
    await renewing
  }
}

/** Returns the number of deliveries handled, including scheduled retries and manual review. */
export async function drainOnce(db: Db, options: DrainOptions = {}): Promise<number> {
  const batch = options.maxPerTenant ?? 10
  const heartbeat = options.heartbeatMs ?? 20_000
  if (
    !Number.isSafeInteger(batch) ||
    batch < 1 ||
    !Number.isSafeInteger(heartbeat) ||
    heartbeat < 1 ||
    heartbeat > 30_000
  ) {
    throw new RangeError('Invalid delivery batch size or heartbeat')
  }
  const handlers = new Map<string, DeliveryHandler>(Object.entries(options.handlers ?? {}))
  handlers.set('audience-notice', { kind: 'local', run: (tx, ctx) => audienceNotice(tx, ctx.event) })
  handlers.set('approval-notice', { kind: 'local', run: (tx, ctx) => approvalNotice(tx, ctx.event) })
  handlers.set('workflow-notice', { kind: 'local', run: (tx, ctx) => workflowNotice(tx, ctx.event) })
  handlers.set('journal', { kind: 'local', run: (tx, ctx) => projectJournal(tx, ctx.event) })
  const tenants = options.tenantId
    ? (
        await db
          .selectFrom('tenants')
          .select('id')
          .where('id', '=', options.tenantId)
          .where('state', '=', 'ACTIVE')
          .execute()
      ).map((row) => row.id)
    : await listActiveTenantIds(db)
  let count = 0
  for (const tenant of tenants) {
    for (let i = 0; i < batch; i++) {
      if (options.signal?.aborted) return count
      const lease = await withTenant(db, tenant, (tx) => claim(tx, tenant, handlers))
      if (!lease) break
      if (lease !== 'settled') await deliver(db, lease, heartbeat)
      count++
    }
  }
  return count
}
