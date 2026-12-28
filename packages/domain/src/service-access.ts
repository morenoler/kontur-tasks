import type {} from '../../db/src/service-schema.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { requireProject, requireIssue } from './permissions.js'
import { Problem } from './errors.js'

export async function requireServiceAgent(
  tx: Tx,
  actor: Context,
  projectId: string,
  issueId?: string,
): Promise<void> {
  const access = await requireProject(tx, actor, projectId)
  if (access.archived_at) throw new Problem('NOT_FOUND')
  if (access.role !== 'agent' && access.role !== 'project_admin') throw new Problem('FORBIDDEN')
  const enabled = await tx
    .selectFrom('projects')
    .select('id')
    .where('id', '=', projectId)
    .where('kind', '=', 'SERVICE')
    .executeTakeFirst()
  if (!enabled) throw new Problem('NOT_FOUND')
  if (issueId) {
    const issue = await requireIssue(tx, actor, issueId)
    if (issue.archived_at || issue.project_id !== projectId) throw new Problem('NOT_FOUND')
  }
}
export async function requireServiceAdmin(tx: Tx, actor: Context, projectId: string): Promise<void> {
  await requireServiceAgent(tx, actor, projectId)
  const access = await requireProject(tx, actor, projectId, 'project.configure')
  if (access.role !== 'project_admin') throw new Problem('FORBIDDEN')
}

function portals(tx: Tx, actor: Context) {
  if (actor.role === 'guest') throw new Problem('FORBIDDEN')
  return tx
    .selectFrom('portals as p')
    .innerJoin('service_brands as b', 'b.id', 'p.brand_id')
    .innerJoin('projects as home', 'home.id', 'b.project_id')
    .innerJoin('customer_profiles as c', 'c.brand_id', 'p.brand_id')
    .innerJoin('memberships as m', 'm.user_id', 'c.user_id')
    .innerJoin('users as u', 'u.id', 'c.user_id')
    .select(['p.id', 'p.slug', 'p.name', 'p.brand_id', 'b.theme', 'b.locale', 'b.channels', 'b.project_id'])
    .where('p.tenant_id', '=', actor.tenant_id)
    .where('c.user_id', '=', actor.user_id)
    .where('c.active', '=', true)
    .where('u.state', '=', 'ACTIVE')
    .where('u.email_verified_at', 'is not', null)
    .where('m.role', '!=', 'guest')
    .where('m.state', '=', 'ACTIVE')
    .where('home.archived_at', 'is', null)
    .where('home.kind', '=', 'SERVICE')
    .where('p.enabled', '=', true)
}
export async function myPortals(tx: Tx, actor: Context) {
  const rows = await portals(tx, actor).orderBy('p.name').orderBy('p.id').execute()
  if (!rows.length && actor.role !== 'customer') throw new Problem('FORBIDDEN')
  return {
    data: rows.map(({ id, slug, name, brand_id, theme, locale }) => ({
      id,
      slug,
      name,
      brand_id,
      theme,
      locale,
    })),
  }
}
export async function requirePortal(tx: Tx, actor: Context, slug: string) {
  const portal = await portals(tx, actor).where('p.slug', '=', slug).executeTakeFirst()
  if (!portal) throw new Problem('NOT_FOUND')
  return portal
}

export function visibleRequests(tx: Tx, actor: Context, portal: { id: string; brand_id: string }) {
  const user = sql`${actor.user_id}::uuid`
  return tx
    .selectFrom('service_requests as sr')
    .innerJoin('issues as i', 'i.id', 'sr.issue_id')
    .innerJoin('projects as p', 'p.id', 'i.project_id')
    .where('sr.tenant_id', '=', actor.tenant_id)
    .where('sr.portal_id', '=', portal.id)
    .where('sr.brand_id', '=', portal.brand_id)
    .where('p.archived_at', 'is', null)
    .where('i.deleted_at', 'is', null)
    .where('i.archived_at', 'is', null).where(sql<boolean>`(sr.requester_id=${user} OR
  EXISTS(SELECT FROM public.request_participants rp
    WHERE rp.tenant_id=sr.tenant_id AND rp.request_id=sr.id AND rp.user_id=${user}) OR
  EXISTS(SELECT FROM public.customer_org_members om
    JOIN public.customer_orgs o ON o.tenant_id=om.tenant_id AND o.id=om.org_id AND o.active
    WHERE om.tenant_id=sr.tenant_id AND om.brand_id=sr.brand_id
      AND om.org_id=sr.shared_org_id AND om.user_id=${user}))`)
}
export async function requirePortalRequest(tx: Tx, actor: Context, slug: string, id: string) {
  const portal = await requirePortal(tx, actor, slug)
  const request = await visibleRequests(tx, actor, portal)
    .selectAll('sr')
    .where('sr.id', '=', id)
    .executeTakeFirst()
  if (!request) throw new Problem('NOT_FOUND')
  return { portal, request }
}
export async function agentRequest(tx: Tx, actor: Context, id: string) {
  const request = await tx.selectFrom('service_requests').selectAll().where('id', '=', id).executeTakeFirst()
  if (!request) throw new Problem('NOT_FOUND')
  await requireServiceAgent(tx, actor, request.project_id, request.issue_id)
  return request
}
export async function touchRequest(tx: Tx, id: string) {
  return tx
    .updateTable('service_requests')
    .set({ version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
    .where('id', '=', id)
    .returning('version')
    .executeTakeFirstOrThrow()
}
