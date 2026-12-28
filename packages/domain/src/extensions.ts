import { retireExtensions } from './extension-access.js'
import { createHook } from './integration-hooks.js'
import { activeService, serviceReader } from './provider-access.js'
import { sql, type Selectable } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import type { DB, Tx } from '../../db/src/index.js'
import {
  blockersManifest,
  blockerReportManifest,
  type Extension,
  type ExtensionInput,
} from '../../contracts/src/integrations.js'
import { requireManager, type Context } from './context.js'
import { audit } from './audit.js'
import { invalidateAccess, lockAccess } from './access.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { paging } from './members.js'
import { issueVisible, requireIssue } from './permissions.js'
import { canonicalJson } from './pagination.js'
import {
  changedAt,
  activeConnection,
  stopDispatches,
  type IntegrationVault,
  type IntegrationQuery,
} from './integrations.js'

const registry = new Map([
  [blockersManifest.id, blockersManifest],
  [blockerReportManifest.id, blockerReportManifest],
])
function present(row: Selectable<DB['extension_installs']>): Extension {
  return {
    id: row.id,
    ...(row.connection_id ? { connection_id: row.connection_id } : {}),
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
export async function installExtension(tx: Tx, ctx: Context, input: ExtensionInput, vault: IntegrationVault) {
  requireManager(ctx)
  const manifest = registry.get(input.manifest.id)
  if (
    !input.confirmed ||
    !manifest ||
    !manifest.api_versions.includes(1) ||
    canonicalJson(manifest) !== canonicalJson(input.manifest)
  )
    invalid('manifest', 'UNKNOWN_MANIFEST')
  if (manifest.points.includes('WEBHOOK') !== !!input.connection_id) invalid('connection_id')
  if (input.connection_id) {
    await lockAccess(tx, ctx)
    const target = await activeConnection(tx, input.connection_id, 'send')
    if (target.provider !== 'WEBHOOK' || target.owner_id !== ctx.user_id || !target.scopes.includes('read'))
      throw new Problem('FORBIDDEN')
  }
  const row = await tx
    .insertInto('extension_installs')
    .values({
      tenant_id: ctx.tenant_id,
      installed_by: ctx.user_id,
      connection_id: input.connection_id ?? null,
      manifest,
      grants: manifest.scopes,
    })
    .onConflict((c) => c.doNothing())
    .returningAll()
    .executeTakeFirst()
  if (!row) throw new Problem('CONFLICT')
  if (input.connection_id)
    await createHook(
      tx,
      ctx,
      {
        connection_id: input.connection_id,
        message_version: 1,
        events: ['issue.created', 'issue.updated', 'issue.transitioned'],
      },
      vault,
      row.id,
    )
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
  const subscriptions = await tx
    .updateTable('webhook_subscriptions')
    .set({ ...changedAt, active: false })
    .where('extension_id', '=', id)
    .where('active', '=', true)
    .returning('id')
    .execute()
  for (const entry of subscriptions) await stopDispatches(tx, 'subscription_id', entry.id)
  await retireExtensions(tx, ctx, [id])
  await invalidateAccess(tx, ctx)
}

function commandAllowed(ctx: Context, project: string) {
  return sql<boolean>`e.manifest->>'id'='demo.blocker-report' AND 'issues.read'=ANY(e.grants) AND 'webhooks.receive'=ANY(e.grants)
 AND e.installed_by=c.owner_id AND w.active AND 'read'=ANY(c.scopes)
 AND ${activeService(ctx, sql`${project}::uuid`)} AND (${serviceReader(ctx)})`
}
function linkedIssues(tx: Tx, ctx: Context, issueId: string, scope: string[] | null) {
  return tx
    .selectFrom('issue_links as l')
    .innerJoin('issues as i', 'i.id', 'l.source_id')
    .where('l.kind', '=', 'BLOCKS')
    .where('l.target_id', '=', issueId)
    .where(issueVisible(ctx))
    .$if(!!scope, (q) => q.where('i.project_id', 'in', scope!))
}

export async function extensionPanels(
  tx: Tx,
  ctx: Context,
  secret: string,
  issueId: string,
  query: IntegrationQuery,
) {
  const issue = await requireIssue(tx, ctx, issueId)
  const page = paging(ctx, secret, 'panels:' + issueId, query),
    after = page.position<string>()
  const rows = await tx
    .selectFrom('extension_installs as e')
    .leftJoin('connections as c', 'e.connection_id', 'c.id')
    .leftJoin('webhook_subscriptions as w', 'w.extension_id', 'e.id')
    .select(['e.id', 'e.manifest', 'c.project_scope'])
    .where('e.state', '=', 'ACTIVE')
    .where(
      sql<boolean>`((e.manifest->>'id'='demo.blockers' AND 'issues.read'=ANY(e.grants)) OR (${commandAllowed(ctx, issue.project_id)}))`,
    )
    .$if(!!after, (q) => q.where('e.id', '>', after!))
    .orderBy('e.id')
    .limit(page.size + 1)
    .execute()
  const results = []
  for (const item of rows) {
    const counts = await linkedIssues(tx, ctx, issueId, item.project_scope)
      .select(sql<number>`count(distinct i.id)::int`.as('count'))
      .executeTakeFirstOrThrow()
    results.push({ id: item.id, manifest_id: item.manifest.id, blockers: counts.count })
  }
  return page.finish(results, (row) => row.id)
}

export async function extensionCommand(
  tx: Tx,
  ctx: Context,
  secret: string,
  issueId: string,
  extensionId: string,
  query: IntegrationQuery,
  tokenId?: string,
) {
  const issue = await requireIssue(tx, ctx, issueId)
  const page = paging(ctx, secret, 'command:' + extensionId + ':' + issueId, query),
    after = page.position<string>()
  const available = await tx
    .selectFrom('extension_installs as e')
    .innerJoin('connections as c', 'e.connection_id', 'c.id')
    .innerJoin('webhook_subscriptions as w', 'w.extension_id', 'e.id')
    .select(['e.id', 'c.project_scope'])
    .where('e.id', '=', extensionId)
    .where('e.state', '=', 'ACTIVE')
    .where(commandAllowed(ctx, issue.project_id))
    .executeTakeFirst()
  if (!available) throw new Problem('NOT_FOUND')
  if (tokenId) {
    const key = await tx
      .selectFrom('personal_tokens')
      .select('extension_id')
      .where('id', '=', tokenId)
      .where('user_id', '=', ctx.user_id)
      .executeTakeFirst()
    if (key?.extension_id !== extensionId) throw new Problem('FORBIDDEN')
  }
  const rows = await linkedIssues(tx, ctx, issueId, available.project_scope)
    .select(['i.id', 'i.key', 'i.summary'])
    .$if(!!after, (q) => q.where('i.id', '>', after!))
    .orderBy('i.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows, (row) => row.id)
}
