import { randomBytes, randomUUID } from 'node:crypto'
import type { Tx } from '../../db/src/index.js'
import type { SourceRow } from '../../db/src/ops-incident-schema.js'
import type { AlertSource } from '../../contracts/src/ops-incidents.js'
import type { IntegrationVault } from './integrations.js'
import type { Context } from './context.js'
import { checkVersion, Problem } from './errors.js'
import { requireOpsService } from './ops-services.js'
import { audit } from './audit.js'
import { changedAt } from './integrations.js'

export const sourceKey = (id: string) => 'ops-alert:' + id

function expose(row: SourceRow): AlertSource {
  const { id, version, service_id, name, active, created_at } = row
  return { id, version: Number(version), service_id, name, active, created_at: created_at.toISOString() }
}
export async function alertSources(tx: Tx, ctx: Context, service_id: string) {
  await requireOpsService(tx, ctx, service_id, 'manage')
  const rows = await tx
    .selectFrom('alert_connections')
    .selectAll()
    .where('service_id', '=', service_id)
    .orderBy('created_at', 'desc')
    .orderBy('id')
    .execute()
  return { data: rows.map(expose) }
}
export async function issueSource(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  service_id: string,
  name: string,
) {
  await requireOpsService(tx, ctx, service_id, 'manage')
  await requireOpsService(tx, ctx, service_id, 'respond')
  const id = randomUUID(),
    signing_secret = randomBytes(32).toString('base64url')
  const sealed_key = vault.seal(ctx.tenant_id, sourceKey(id), { signing_secret })
  const row = await tx
    .insertInto('alert_connections')
    .values({ id, tenant_id: ctx.tenant_id, author_id: ctx.user_id, service_id, name, sealed_key })
    .returningAll()
    .executeTakeFirstOrThrow()
  await audit(tx, ctx, {
    target_type: 'alert_connection',
    target_id: id,
    action: 'alert.connection_created',
    changes: { service_id },
  })
  return { ...expose(row), signing_secret }
}
export async function accessSource(tx: Tx, ctx: Context, id: string, lock = false) {
  const q = tx.selectFrom('alert_connections').selectAll().where('id', '=', id)
  const row = await (lock ? q.forUpdate() : q).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  await requireOpsService(tx, ctx, row.service_id, 'manage')
  return row
}
export async function revokeSource(tx: Tx, ctx: Context, id: string, version: number) {
  const row = await accessSource(tx, ctx, id, true)
  checkVersion(row.version, version)
  if (!row.active) throw new Problem('CONFLICT')
  const updated = await tx
    .updateTable('alert_connections')
    .set({ active: false, sealed_key: '', ...changedAt })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await audit(tx, ctx, {
    target_type: 'alert_connection',
    target_id: id,
    action: 'alert.connection_revoked',
    changes: { service_id: row.service_id },
  })
  return expose(updated)
}
