import { createHash } from 'node:crypto'
import { sql } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import { withTenant, type Db, type Tx } from '../../db/src/index.js'
import { inboundHook, maxHookBytes, type InboundHook } from '../../contracts/src/integrations.js'
import { activeContext, requireManager, type Context } from './context.js'
import { Problem } from './errors.js'
import { requireFeature } from './features.js'
import { emitEvent } from './events.js'
import {
  checkScope,
  integrationCredentials,
  type IntegrationVault,
  type Service,
  type ServiceSecrets,
} from './integrations.js'
import { requireIssue, requireProject } from './permissions.js'

type Verify = (connection: Service, keys: ServiceSecrets) => void
type Validated = {
  subscription: Service
  actor: Context
  tx: Tx
  raw: Buffer
  digest: string
  value: unknown
}
export type NativeInbound = (
  event: Validated,
) => Promise<{ id: string; state: 'ACCEPTED' | 'IGNORED' | 'APPLIED' } | { challenge: string } | undefined>

function parsed(body: Buffer) {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
    function check(data: unknown, level: number) {
      if (level > 32) throw new Error()
      if (
        (typeof data === 'number' && !Number.isFinite(data)) ||
        (typeof data === 'string' && data.includes('\0'))
      )
        throw new Error()
      if (data && typeof data === 'object') {
        for (const [field, item] of Object.entries(data)) {
          if (['__proto__', 'constructor', 'prototype'].includes(field) || field.includes('\0'))
            throw new Error()
          check(item, level + 1)
        }
      }
    }
    check(value, 0)
    return value
  } catch {
    throw new Problem('BAD_REQUEST')
  }
}

async function persist(tx: Tx, actor: Context, connection: Service, input: InboundHook, digest: string) {
  checkScope(connection, input.project_id)
  if ((await requireProject(tx, actor, input.project_id)).archived_at) throw new Problem('CONFLICT')
  if (input.issue_id) {
    const issue = await requireIssue(tx, actor, input.issue_id)
    if (issue.archived_at || issue.project_id !== input.project_id) throw new Problem('NOT_FOUND')
  }
  const prior = await tx
    .selectFrom('inbound_events')
    .select(['id', 'digest', 'state'])
    .where('connection_id', '=', connection.id)
    .where('external_id', '=', input.event_id)
    .executeTakeFirst()
  if (prior) {
    if (prior.digest !== digest) throw new Problem('KEY_REUSED')
    return { id: prior.id, state: prior.state }
  }
  const tenant_id = actor.tenant_id
  const row = await tx
    .insertInto('inbound_events')
    .values({ tenant_id, connection_id: connection.id, external_id: input.event_id, digest })
    .returning(['id', 'state'])
    .executeTakeFirstOrThrow()
  const updated = await tx
    .updateTable('connections')
    .set({ last_sync_at: sql<Date>`clock_timestamp()`, input_sequence: sql<string>`input_sequence+1` })
    .where('id', '=', connection.id)
    .returning('input_sequence')
    .executeTakeFirstOrThrow()
  await emitEvent(tx, {
    tenant_id,
    actor_id: actor.user_id,
    aggregate_type: 'connection',
    aggregate_id: connection.id,
    aggregate_version: updated.input_sequence,
    event_type: 'hook.received',
    correlation_id: actor.trace_id,
    payload: { ...input, data: input.data ?? {} },
  })
  return row
}

/** Authenticate over the untouched bytes before accepting any caller-selected
 * routing fields, including event_id, organization, actor and project. */
export async function receiveHook(
  db: Db,
  vault: IntegrationVault,
  id: string,
  trace: string,
  raw: Buffer,
  verify: Verify,
  native?: NativeInbound,
) {
  if (raw.length > maxHookBytes) throw new Problem('PAYLOAD_TOO_LARGE')
  const route = await sql<{ tenant: string | null }>`SELECT public.hook_route(${id}::uuid) AS tenant`.execute(
    db,
  )
  const tenant_id = route.rows[0]?.tenant
  if (!tenant_id) throw new Problem('NOT_FOUND')
  return withTenant(db, tenant_id, async (tx) => {
    await tx
      .selectFrom('tenants')
      .select('id')
      .where('id', '=', tenant_id)
      .forShare()
      .executeTakeFirstOrThrow()
    const connection = await tx
      .selectFrom('connections')
      .selectAll()
      .where('id', '=', id)
      .where('state', '=', 'ACTIVE')
      .forUpdate()
      .executeTakeFirst()
    if (!connection) throw new Problem('NOT_FOUND')
    verify(connection, await integrationCredentials(tx, vault, connection))
    await requireFeature(tx, { tenant_id }, 'INTEGRATIONS')
    if (!connection.scopes.includes('write')) throw new Problem('FORBIDDEN')
    const mapping = await tx
      .selectFrom('external_mappings')
      .select('local_id')
      .where('kind', '=', 'ACCOUNT')
      .where('external_id', '=', connection.external_account)
      .where('connection_id', '=', connection.id)
      .executeTakeFirst()
    if (!mapping || mapping.local_id !== connection.owner_id) throw new Problem('FORBIDDEN')
    const actor = await activeContext(tx, { tenant_id, user_id: mapping.local_id, trace_id: trace })
    requireManager(actor)
    const digest = createHash('sha256').update(raw).digest('hex')
    const value = parsed(raw)
    const consumed = await native?.({ tx, subscription: connection, actor, raw, digest, value })
    if (consumed) return consumed
    const input = inboundHook.safeParse(value)
    if (!input.success) throw new Problem('VALIDATION_ERROR')
    return persist(tx, actor, connection, input.data, digest)
  })
}
