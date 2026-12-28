import { createHash } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import { Problem } from './errors.js'
import { canonicalJson } from './pagination.js'

export type CommandInput = {
  tenant_id: string
  subject_id: string
  method: string
  path: string
  key: string
  body: unknown
  version?: number
  access_revision: string
  /** For a read that may enqueue work, remember only the job handle. */
  onlyAccepted?: boolean
  /** One-time credentials belong to the initial response only, never to stored replays. */
  omitFromReplay?: readonly string[]
}

export type Result<T = unknown> = {
  status: number
  body?: T
  headers?: Record<string, string>
}

const now = sql<Date>`clock_timestamp()`
const expires = sql<Date>`clock_timestamp() + interval '24 hours'`

async function revision(tx: Tx, input: CommandInput, phase: 'execute' | 'store' | 'replay') {
  let query = tx
    .selectFrom('tenants')
    .select([
      'access_revision',
      sql<boolean>`xmin = pg_current_xact_id_if_assigned()::xid`.as('written_here'),
    ])
    .where('id', '=', input.tenant_id)
    .where('id', '=', sql<string>`public.current_tenant_id()`)
    .where('state', '=', 'ACTIVE')
  // Hold a stable access revision until commit. Acquiring this shared lock only
  // after execution avoids lock upgrades when a command changes membership.
  if (phase !== 'execute') query = query.forShare()
  const row = await query.executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (row.access_revision !== input.access_revision && !(phase === 'store' && row.written_here)) {
    throw new Problem('CONFLICT')
  }
  return row.access_revision
}

/**
 * Check current user and resource permissions before calling. The callback
 * checks If-Match and writes the domain effect, history and outbox using tx.
 * A thrown error must propagate to the transaction boundary.
 */
export async function runCommand<T>(
  tx: Tx,
  input: CommandInput,
  execute: () => Promise<Result<T>>,
): Promise<Result<T>> {
  if (!input.key?.trim()) throw new Problem('PRECONDITION_REQUIRED')
  if (input.key.length > 255 || !input.subject_id || !input.method || !input.path)
    throw new Problem('BAD_REQUEST')
  const fingerprint = createHash('sha256')
    .update(canonicalJson({ body: input.body, version: input.version }))
    .digest('hex')
  const identity = {
    tenant_id: input.tenant_id.toLowerCase(),
    subject_id: input.subject_id,
    method: input.method.toUpperCase(),
    path: input.path,
    key: input.key,
  }

  // Serialize only identical keys until commit. Delaying the insert until after
  // the command avoids a foreign-key lock upgrade when updating the tenant itself.
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${canonicalJson(identity)}::text, 2))`.execute(tx)
  const record = await tx
    .selectFrom('idempotency_records')
    .select([
      'fingerprint',
      'access_revision',
      'response_status',
      'response_headers',
      'response_body',
      sql<boolean>`response_body IS NOT NULL`.as('has_body'),
    ])
    .where('tenant_id', '=', identity.tenant_id)
    .where('subject_id', '=', identity.subject_id)
    .where('method', '=', identity.method)
    .where('path', '=', identity.path)
    .where('key', '=', identity.key)
    .where('expires_at', '>', now)
    .forUpdate()
    .executeTakeFirst()
  if (record) {
    const current = await revision(tx, input, 'replay')
    if (record.access_revision !== current) throw new Problem('CONFLICT')
    if (record.fingerprint !== fingerprint) throw new Problem('KEY_REUSED')
    if (record.response_status === null) throw new Problem('IN_PROGRESS', [], 1)
    const result: Result<T> = { status: record.response_status }
    if (record.has_body) result.body = record.response_body as T
    if (record.response_headers) result.headers = record.response_headers as Record<string, string>
    return result
  }

  await revision(tx, input, 'execute')
  const result = await execute()
  if (input.onlyAccepted && result.status !== 202) return result
  const finalRevision = await revision(tx, input, 'store')
  const stored =
    input.omitFromReplay && result.body && typeof result.body === 'object'
      ? Object.fromEntries(
          Object.entries(result.body).filter(([key]) => !input.omitFromReplay!.includes(key)),
        )
      : result.body
  const body = stored === undefined ? null : sql`${JSON.stringify(stored)}::jsonb`
  const reply = {
    fingerprint,
    access_revision: finalRevision,
    response_status: result.status,
    response_body: body,
    response_headers: result.headers ?? null,
    expires_at: expires,
    created_at: now,
    updated_at: now,
  }
  const recorded = await tx
    .insertInto('idempotency_records')
    .values({ ...identity, ...reply })
    .onConflict((c) =>
      c
        .columns(['tenant_id', 'subject_id', 'method', 'path', 'key'])
        .doUpdateSet({ ...reply, version: sql<string>`idempotency_records.version + 1` })
        .where('idempotency_records.expires_at', '<=', now),
    )
    .returning('id')
    .executeTakeFirst()
  if (!recorded) throw new Problem('IN_PROGRESS', [], 1)
  return result
}
