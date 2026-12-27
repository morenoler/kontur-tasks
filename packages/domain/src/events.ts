import { sql, type ColumnType, type Generated, type Selectable } from 'kysely'
import { getMembership, withTenant, type DB, type Db, type Tx } from '../../db/src/index.js'
import { audit, type Subject } from './audit.js'
import { Problem } from './errors.js'

export interface EventInput {
  tenant_id: string
  actor_id: string | null
  aggregate_type: string
  aggregate_id: string
  aggregate_version: number | string
  event_type: string
  correlation_id: string
  payload?: Record<string, unknown>
  event_seq?: number
  schema_version?: number
  causation_id?: string | null
}

export type StoredEvent = Selectable<DB['outbox_events']>

declare module '../../db/src/index.js' {
  interface DB {
    event_journal: {
      id: Generated<string>
      tenant_id: string
      event_id: string
      position: ColumnType<string, string | number, never>
      aggregate_type: string
      aggregate_id: string
      aggregate_version: string
      event_seq: number
      event_type: string
      occurred_at: Date
      projected_at: Generated<Date>
    }
  }
}

/** Called inside the same transaction as the aggregate mutation and history. */
export async function emitEvent(
  tx: Tx,
  input: EventInput,
  consumers: string[] = ['journal'],
): Promise<string> {
  const unique = [...new Set(consumers)]
  if (
    !unique.length ||
    unique.some((name) => !name.trim()) ||
    !input.event_type.trim() ||
    !input.aggregate_type.trim()
  ) {
    throw new Problem('VALIDATION_ERROR')
  }
  const { id } = await tx
    .insertInto('outbox_events')
    .values({
      tenant_id: input.tenant_id,
      actor_id: input.actor_id,
      aggregate_type: input.aggregate_type,
      aggregate_id: input.aggregate_id,
      aggregate_version: input.aggregate_version,
      event_seq: input.event_seq ?? 1,
      event_type: input.event_type,
      schema_version: input.schema_version ?? 1,
      correlation_id: input.correlation_id,
      causation_id: input.causation_id ?? null,
      payload: input.payload ?? {},
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await tx
    .insertInto('deliveries')
    .values(unique.map((consumer) => ({ tenant_id: input.tenant_id, event_id: id, consumer })))
    .execute()
  return id
}

/**
 * Store only the information needed to invalidate a resource. SSE must check the
 * viewer's current object permissions before exposing even this projection.
 */
export async function projectJournal(tx: Tx, event: StoredEvent): Promise<void> {
  // Lock through commit: a concurrently allocated sequence alone can skip late commits.
  await sql`SELECT pg_advisory_xact_lock(hashtextextended('journal:' || ${event.tenant_id}::text, 0))`.execute(
    tx,
  )
  await sql`
    INSERT INTO public.event_journal (
      tenant_id, event_id, position, aggregate_type, aggregate_id, aggregate_version, event_seq, event_type, occurred_at
    )
    SELECT e.tenant_id, e.id,
           coalesce((SELECT max(position) FROM public.event_journal WHERE tenant_id = e.tenant_id), 0) + 1,
           e.aggregate_type, e.aggregate_id, e.aggregate_version, e.event_seq, e.event_type, e.occurred_at
    FROM public.outbox_events e
    WHERE e.tenant_id = ${event.tenant_id}::uuid AND e.id = ${event.id}::uuid
    ON CONFLICT (tenant_id, event_id) DO NOTHING
  `.execute(tx)
}

export type Resolution = 'retry' | 'confirmed-delivered' | 'confirmed-not-delivered'

async function asOperator<T>(db: Db, subject: Subject, callback: (tx: Tx) => Promise<T>): Promise<T> {
  if (!(await getMembership(db, subject.tenant_id, subject.user_id))) throw new Problem('NOT_FOUND')
  return withTenant(db, subject.tenant_id, async (tx) => {
    const operator = await tx
      .selectFrom('memberships as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .innerJoin('tenants as t', 't.id', 'm.tenant_id')
      .select('m.role')
      .where('m.user_id', '=', subject.user_id)
      .where('m.state', '=', 'ACTIVE')
      .where('u.state', '=', 'ACTIVE')
      .where('t.state', '=', 'ACTIVE')
      .forShare()
      .executeTakeFirst()
    if (!operator) throw new Problem('NOT_FOUND')
    if (!['owner', 'admin'].includes(operator.role)) throw new Problem('FORBIDDEN')
    return callback(tx)
  })
}

export async function inspectDelivery(db: Db, subject: Subject, deliveryId: string) {
  return asOperator(db, subject, async (tx) => {
    const row = await tx
      .selectFrom('deliveries')
      .select(['id as delivery_id', 'consumer', 'state', 'attempt', 'error_code', 'next_at'])
      .where('id', '=', deliveryId)
      .executeTakeFirst()
    if (!row) throw new Problem('NOT_FOUND')
    return { ...row, requires_reconciliation: row.state === 'UNKNOWN' }
  })
}

/** Only a positive reconciliation decision may leave UNKNOWN. Keep the delivery ID stable. */
export async function resolveDelivery(
  db: Db,
  subject: Subject,
  deliveryId: string,
  resolution: Resolution = 'retry',
): Promise<'PENDING' | 'SUCCEEDED'> {
  if (!['retry', 'confirmed-delivered', 'confirmed-not-delivered'].includes(resolution))
    throw new Problem('BAD_REQUEST')
  return asOperator<'PENDING' | 'SUCCEEDED'>(db, subject, async (tx) => {
    const row = await tx
      .selectFrom('deliveries')
      .selectAll()
      .where('id', '=', deliveryId)
      .forUpdate()
      .executeTakeFirst()
    if (!row) throw new Problem('NOT_FOUND')
    if (resolution === 'retry' ? row.state !== 'FAILED' : row.state !== 'UNKNOWN')
      throw new Problem('CONFLICT')
    const delivered = resolution === 'confirmed-delivered'
    if (delivered) {
      await tx
        .insertInto('processed_events')
        .values({
          tenant_id: row.tenant_id,
          consumer: row.consumer,
          event_id: row.event_id,
        })
        .onConflict((conflict) => conflict.columns(['tenant_id', 'consumer', 'event_id']).doNothing())
        .execute()
    }
    const next = delivered ? 'SUCCEEDED' : 'PENDING'
    await tx
      .updateTable('deliveries')
      .set({
        state: next,
        attempt: delivered ? row.attempt : 0,
        error_code: null,
        next_at: sql<Date>`clock_timestamp()`,
        updated_at: sql<Date>`clock_timestamp()`,
        version: sql<string>`version + 1`,
      })
      .where('id', '=', deliveryId)
      .execute()
    await audit(tx, subject, {
      action: resolution === 'retry' ? 'delivery.retry' : 'delivery.reconciled',
      target_type: 'delivery',
      target_id: deliveryId,
      changes: { from: row.state, to: next, attempt: row.attempt, error_code: row.error_code, resolution },
    })
    return next
  })
}
