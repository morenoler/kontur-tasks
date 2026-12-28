import { sql } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { requireManager } from './context.js'
import { audit } from './audit.js'
import { Problem } from './errors.js'

/** Invalidate all derived credentials when the installation, endpoint or
 * subscription is disabled. Delivery cancellation runs in the same transaction. */
export async function retireExtensions(tx: Tx, ctx: Context, installations: (string | null)[]) {
  const ids = installations.filter((id): id is string => !!id)
  if (!ids.length) return
  const changed = { updated_at: sql<Date>`clock_timestamp()`, version: sql<string>`version+1` }
  const affected = await tx
    .updateTable('extension_installs')
    .set({ ...changed, state: 'REVOKED', grants: [] })
    .where('id', 'in', ids)
    .where('state', '=', 'ACTIVE')
    .returning('id')
    .execute()
  await tx
    .updateTable('personal_tokens')
    .set({ ...changed, revoked_at: sql<Date>`clock_timestamp()` })
    .where('extension_id', 'in', ids)
    .where('revoked_at', 'is', null)
    .execute()
  for (const row of affected)
    await audit(tx, ctx, { target_type: 'extension', target_id: row.id, action: 'extension.revoke' })
}

export async function authorizeExtensionToken(tx: Tx, ctx: Context, id: string, scopes: string[]) {
  requireManager(ctx)
  const current = await tx
    .selectFrom('tenants')
    .select('access_revision')
    .where('id', '=', ctx.tenant_id)
    .forShare()
    .executeTakeFirstOrThrow()
  if (current.access_revision !== ctx.access_revision) throw new Problem('CONFLICT')
  if (scopes.length !== 1 || scopes[0] !== 'read') throw new Problem('FORBIDDEN')
  const found = await tx
    .selectFrom('extension_installs as e')
    .innerJoin('connections as c', 'e.connection_id', 'c.id')
    .innerJoin('webhook_subscriptions as w', 'w.extension_id', 'e.id')
    .select('e.id')
    .where('e.id', '=', id)
    .where('e.installed_by', '=', ctx.user_id)
    .where('e.state', '=', 'ACTIVE')
    .where('c.owner_id', '=', ctx.user_id)
    .where('c.state', '=', 'ACTIVE')
    .where('w.active', '=', true)
    .where(
      sql<boolean>`e.manifest->>'id'='demo.blocker-report' AND 'issues.read'=ANY(e.grants) AND 'webhooks.receive'=ANY(e.grants)`,
    )
    .forShare(['e', 'c', 'w'])
    .executeTakeFirst()
  if (!found) throw new Problem('NOT_FOUND')
}
