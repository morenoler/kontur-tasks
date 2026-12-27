import { requireAdministrator } from './permissions.js'
import { ensureCompatibleRole } from './projects.js'
import { sql } from 'kysely'
import type { z } from 'zod'
import type { Tx } from '../../db/src/index.js'
import type { Member } from '../../contracts/src/types.js'
import type { memberQuery, memberPatch, auditQuery } from '../../contracts/src/identity.js'
import { audit } from './audit.js'
import { requireManager, type Context } from './context.js'
import { Problem, checkVersion } from './errors.js'
import { emitEvent } from './events.js'
import { encodeCursor, decodeCursor, pageResult, pageSize } from './pagination.js'

function members(tx: Tx) {
  return tx
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .where('u.form_service', '=', false)
    .select(['m.id', 'm.user_id', 'u.name', 'u.email', 'm.role', 'm.state', 'm.version'])
}
function memberDTO(row: Omit<Member, 'version'> & { version: string }): Member {
  return { ...row, version: Number(row.version) }
}
export function paging<T extends { cursor?: string; limit?: number }>(
  ctx: Context,
  secret: string,
  resource: string,
  params: T,
) {
  const { cursor, limit, ...filters } = params
  const size = pageSize(limit)
  const scope = {
    tenant_id: ctx.tenant_id,
    user_id: ctx.user_id,
    access_revision: ctx.access_revision,
    query: { resource, filters, size },
  }
  return {
    size,
    position: <P>() => (cursor ? decodeCursor<P>(secret, scope, cursor) : undefined),
    finish: <R>(rows: readonly R[], getKey: (row: R) => unknown) =>
      pageResult(rows, size, (row) => encodeCursor(secret, scope, getKey(row))),
  }
}
export async function listMembers(tx: Tx, ctx: Context, secret: string, params: z.infer<typeof memberQuery>) {
  if (ctx.role === 'guest' || ctx.role === 'customer') throw new Problem('FORBIDDEN')
  const page = paging(ctx, secret, 'members', params)
  const last = page.position<{ name: string; id: string }>()
  let rows = members(tx).where('m.tenant_id', '=', ctx.tenant_id)
  if (ctx.role === 'member') rows = rows.where('m.state', '=', 'ACTIVE').where('u.state', '=', 'ACTIVE')
  if (params.q)
    rows = rows.where(
      sql<boolean>`strpos(lower(u.name COLLATE pg_catalog."pg_c_utf8"),${params.q.toLowerCase()})>0 OR strpos(u.email,${params.q.toLowerCase()})>0`,
    )
  if (last) rows = rows.where(sql<boolean>`(u.name,m.id)>(${last.name},${last.id}::uuid)`)
  const result = await rows
    .orderBy('u.name')
    .orderBy('m.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(result.map(memberDTO), (row) => ({ name: row.name, id: row.id }))
}
export async function changeMember(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number,
  patch: z.infer<typeof memberPatch>,
  leave = false,
) {
  if (!leave) requireManager(ctx)
  if (leave && id !== ctx.membership_id) throw new Problem('FORBIDDEN')
  const tenant = await tx
    .selectFrom('tenants')
    .select('access_revision')
    .where('id', '=', ctx.tenant_id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  if (tenant.access_revision !== ctx.access_revision) throw new Problem('CONFLICT')
  const before = await tx
    .selectFrom('memberships')
    .selectAll()
    .where('id', '=', id)
    .where('user_id', 'in', tx.selectFrom('users').select('id').where('form_service', '=', false))
    .forUpdate()
    .executeTakeFirst()
  if (!before) throw new Problem('NOT_FOUND')
  if (!leave && ctx.role !== 'owner' && (before.role === 'owner' || patch.role === 'owner'))
    throw new Problem('FORBIDDEN')
  checkVersion(before.version, version)
  const state = leave ? 'DISABLED' : (patch.state ?? before.state)
  const role = leave ? before.role : (patch.role ?? before.role)
  if (before.role !== role || state !== before.state) {
    if (state === 'ACTIVE') await ensureCompatibleRole(tx, ctx.tenant_id, before.user_id, role)
    await tx
      .updateTable('memberships')
      .set({ role, state, version: version + 1, updated_at: new Date() })
      .where('id', '=', id)
      .execute()
    if (state === 'DISABLED') await requireAdministrator(tx, { userId: before.user_id })
    const action = leave ? 'membership.left' : 'membership.updated'
    const changes = { before: { role: before.role, state: before.state }, after: { role, state } }
    await audit(tx, ctx, {
      action,
      target_type: 'membership',
      target_id: id,
      subject_id: before.user_id,
      changes,
    })
    await emitEvent(tx, {
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      aggregate_id: id,
      aggregate_type: 'membership',
      aggregate_version: version + 1,
      event_type: action,
      correlation_id: ctx.trace_id,
      payload: changes,
    })
  }
  return memberDTO(await members(tx).where('m.id', '=', id).executeTakeFirstOrThrow())
}
export async function listAudit(tx: Tx, ctx: Context, secret: string, params: z.infer<typeof auditQuery>) {
  requireManager(ctx)
  const page = paging(ctx, secret, 'audit', params)
  const cursor = page.position<{ at: string; id: string }>()
  let query = tx
    .selectFrom('audit_log')
    .select([
      'id',
      'actor_id',
      'subject_id',
      'action',
      'target_id',
      'target_type',
      'changes',
      'outcome',
      'trace_id',
      sql<string>`to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('occurred_at'),
    ])
    .where('tenant_id', '=', ctx.tenant_id)
  if (cursor)
    query = query.where(sql<boolean>`(occurred_at,id)<(${cursor.at}::timestamptz,${cursor.id}::uuid)`)
  if (params.from) query = query.where('occurred_at', '>=', new Date(params.from))
  if (params.to) query = query.where('occurred_at', '<', new Date(params.to))
  if (params.from && params.to && Date.parse(params.from) >= Date.parse(params.to))
    throw new Problem('VALIDATION_ERROR')
  for (const key of ['actor_id', 'subject_id', 'target_type', 'target_id', 'action'] as const) {
    const value = params[key]
    if (value) query = query.where(key, '=', value)
  }
  const result = await query
    .orderBy('occurred_at', 'desc')
    .orderBy('id', 'desc')
    .limit(page.size + 1)
    .execute()
  return page.finish(result, (row) => ({ at: row.occurred_at, id: row.id }))
}
