import { sql } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import type { Tx } from '../../db/src/index.js'
import type { ExternalLink, LinkInput } from '../../contracts/src/provider-actions.js'
import { activeConnection, checkScope, type IntegrationQuery } from './integrations.js'
import type { Context } from './context.js'
import { requireIssue } from './permissions.js'
import { activeService, assertServiceOwner, serviceReader } from './provider-access.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { audit } from './audit.js'
import { paging } from './members.js'

export async function listExternalLinks(
  tx: Tx,
  ctx: Context,
  secret: string,
  issueId: string,
  query: IntegrationQuery,
) {
  const issue = await requireIssue(tx, ctx, issueId)
  const page = paging(ctx, secret, 'external-links:' + issueId, query),
    after = page.position<string>()
  const rows =
    await sql<ExternalLink>`SELECT l.id,l.version::float8 AS version,l.connection_id,l.kind,l.external_id,l.url,l.title,c.provider
 FROM public.external_issue_links l JOIN public.connections c ON c.tenant_id=l.tenant_id AND c.id=l.connection_id
 WHERE l.issue_id=${issueId}::uuid AND ${activeService(ctx, sql`${issue.project_id}::uuid`)}
 AND 'read'=ANY(c.scopes) AND (${serviceReader(ctx)})
 ${after ? sql`AND l.id>${after}::uuid` : sql``} ORDER BY l.id LIMIT ${page.size + 1}`.execute(tx)
  return page.finish(rows.rows, (row) => row.id)
}
export async function authorizePage(tx: Tx, ctx: Context, issueId: string, connectionId: string) {
  const issue = await requireIssue(tx, ctx, issueId, 'issue.link')
  const connection = await activeConnection(tx, connectionId, 'read')
  if (connection.provider !== 'CONFLUENCE') throw new Problem('NOT_FOUND')
  checkScope(connection, issue.project_id, ctx.user_id)
  await assertServiceOwner(tx, ctx, connection, issue.project_id)
}
export async function linkPage(
  tx: Tx,
  ctx: Context,
  issueId: string,
  input: LinkInput,
): Promise<ExternalLink> {
  await authorizePage(tx, ctx, issueId, input.connection_id)
  const target = new URL(input.url)
  const match = target.pathname.match(/^\/wiki\/(?:spaces\/[^/]+\/)?pages\/(\d+)(?:\/|$)/)
  if (!target.hostname.endsWith('.atlassian.net') || !match || match[1] !== input.external_id) invalid('url')
  // Persist only the canonical path. Query strings can carry sharing tokens.
  const url = target.origin + target.pathname
  const created = await tx
    .insertInto('external_issue_links')
    .values({ ...input, url, tenant_id: ctx.tenant_id, issue_id: issueId, kind: 'PAGE' })
    .onConflict((c) => c.doNothing())
    .returning(['id', 'version'])
    .executeTakeFirst()
  if (!created) throw new Problem('CONFLICT')
  await audit(tx, ctx, {
    target_type: 'issue',
    target_id: issueId,
    action: 'integration_link.create',
    changes: { connection_id: input.connection_id, link_id: created.id },
  })
  return {
    ...input,
    id: created.id,
    version: Number(created.version),
    url,
    provider: 'CONFLUENCE',
    kind: 'PAGE',
  }
}
export async function unlinkExternal(tx: Tx, ctx: Context, issueId: string, id: string, version?: number) {
  const issue = await requireIssue(tx, ctx, issueId, 'issue.link')
  const current = await tx
    .selectFrom('external_issue_links as l')
    .innerJoin('connections as c', 'c.id', 'l.connection_id')
    .select(['l.id', 'l.version', 'l.connection_id'])
    .where('l.id', '=', id)
    .where('l.issue_id', '=', issueId)
    .where(activeService(ctx, sql`${issue.project_id}::uuid`))
    .where(sql<boolean>`'read'=ANY(c.scopes) AND (${serviceReader(ctx)})`)
    .forUpdate('l')
    .executeTakeFirst()
  if (!current) throw new Problem('NOT_FOUND')
  checkVersion(current.version, version)
  await tx.deleteFrom('external_issue_links').where('id', '=', current.id).execute()
  await audit(tx, ctx, {
    target_type: 'issue',
    target_id: issueId,
    action: 'integration_link.remove',
    changes: { connection_id: current.connection_id, link_id: id },
  })
}
