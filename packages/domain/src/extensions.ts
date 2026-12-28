import { sql, type Selectable } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import type { DB, Tx } from '../../db/src/index.js'
import { blockersManifest, type Extension, type ExtensionInput } from '../../contracts/src/integrations.js'
import { requireManager, type Context } from './context.js'
import { audit } from './audit.js'
import { invalidateAccess, lockAccess } from './access.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { paging } from './members.js'
import { issueVisible, requireIssue } from './permissions.js'
import { canonicalJson } from './pagination.js'
import { changedAt, type IntegrationQuery } from './integrations.js'

const registry = new Map([[blockersManifest.id, blockersManifest]])
function present(row: Selectable<DB['extension_installs']>): Extension {
  return {
    id: row.id,
    version: Number(row.version),
    created_at: row.created_at.toISOString(),
    manifest: row.manifest,
    grants: row.grants,
    active: row.state === 'ACTIVE',
  }
}
export async function listExtensions(tx: Tx, ctx: Context, secret: string, query: IntegrationQuery) {
  requireManager(ctx)
  const page = paging(ctx, secret, 'extensions', query),
    after = page.position<string>()
  const rows = await tx
    .selectFrom('extension_installs')
    .selectAll()
    .$if(!!after, (q) => q.where('id', '>', after!))
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(present), (row) => row.id)
}
export async function installExtension(tx: Tx, ctx: Context, input: ExtensionInput) {
  requireManager(ctx)
  const manifest = registry.get(input.manifest.id)
  if (
    !input.confirmed ||
    !manifest ||
    !manifest.api_versions.includes(1) ||
    canonicalJson(manifest) !== canonicalJson(input.manifest)
  )
    invalid('manifest', 'UNKNOWN_MANIFEST')
  const row = await tx
    .insertInto('extension_installs')
    .values({ tenant_id: ctx.tenant_id, installed_by: ctx.user_id, manifest, grants: manifest.scopes })
    .onConflict((c) => c.doNothing())
    .returningAll()
    .executeTakeFirst()
  if (!row) throw new Problem('CONFLICT')
  await audit(tx, ctx, {
    target_type: 'extension',
    target_id: row.id,
    action: 'extension.install',
    changes: { manifest_id: manifest.id, version: manifest.version, grants: row.grants },
  })
  return present(row)
}
export async function revokeExtension(tx: Tx, ctx: Context, id: string, version?: number) {
  requireManager(ctx)
  await lockAccess(tx, ctx)
  const row = await tx
    .selectFrom('extension_installs')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  checkVersion(row.version, version)
  if (row.state === 'REVOKED') return
  // Built-in panel grants are checked at every request. No long-lived
  // credential or application cookie is ever delegated to the iframe.
  await tx
    .updateTable('extension_installs')
    .set({ ...changedAt, state: 'REVOKED', grants: [] })
    .where('id', '=', id)
    .execute()
  await invalidateAccess(tx, ctx)
  await audit(tx, ctx, { target_type: 'extension', target_id: id, action: 'extension.revoke' })
}
export async function extensionPanels(
  tx: Tx,
  ctx: Context,
  secret: string,
  issueId: string,
  query: IntegrationQuery,
) {
  await requireIssue(tx, ctx, issueId)
  const page = paging(ctx, secret, 'panels:' + issueId, query),
    after = page.position<string>()
  const active = await tx
    .selectFrom('extension_installs')
    .select('id')
    .where('state', '=', 'ACTIVE')
    .where(sql<boolean>`manifest->>'id'='demo.blockers' AND 'issues.read'=ANY(grants)`)
    .$if(!!after, (q) => q.where('id', '>', after!))
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  if (!active.length) return { data: [], next_cursor: null, has_more: false }
  const row = await tx
    .selectFrom('issue_links as l')
    .innerJoin('issues as i', 'i.id', 'l.source_id')
    .select(sql<number>`count(distinct i.id)::int`.as('count'))
    .where('l.kind', '=', 'BLOCKS')
    .where('l.target_id', '=', issueId)
    .where(issueVisible(ctx))
    .executeTakeFirstOrThrow()
  return page.finish(
    active.map(({ id }) => ({ id, manifest_id: 'demo.blockers', blockers: row.count })),
    (item) => item.id,
  )
}
