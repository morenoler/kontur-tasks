import type { Tx } from '../../db/src/index.js'
import type { PortalDecision } from '../../contracts/src/service.js'
import type { Vote } from '../../contracts/src/approvals.js'
import type { Context } from './context.js'
import { sql } from 'kysely'
import { requirePortal, requireServiceAdmin } from './service-access.js'
import { Problem } from './errors.js'
import { paging } from './members.js'
import { lockProject } from './issues.js'
import { recordVote } from './approvals.js'

export async function portalVoters(tx: Tx, ctx: Context, project: string) {
  await requireServiceAdmin(tx, ctx, project)
  const data = await tx
    .selectFrom('customer_profiles as c')
    .innerJoin('portals as p', 'p.brand_id', 'c.brand_id')
    .innerJoin('brand_routes as r', 'r.brand_id', 'c.brand_id')
    .innerJoin('memberships as m', 'm.user_id', 'c.user_id')
    .innerJoin('users as u', 'u.id', 'c.user_id')
    .where('r.project_id', '=', project)
    .where('p.enabled', '=', true)
    .where('m.state', '=', 'ACTIVE')
    .where('m.role', '!=', 'guest')
    .where('u.state', '=', 'ACTIVE')
    .where('u.email_verified_at', 'is not', null)
    .where('c.active', '=', true)
    .select(['u.id', 'u.name'])
    .distinct()
    .orderBy('u.name')
    .orderBy('u.id')
    .execute()
  return { data }
}

// The electorate is a narrow, revocable capability for a decision, never a request share.
function cards(tx: Tx, ctx: Context, portal_id: string) {
  return tx
    .selectFrom('approvals as a')
    .innerJoin('approval_voters as v', 'v.approval_id', 'a.id')
    .innerJoin('service_requests as sr', 'sr.issue_id', 'a.issue_id')
    .innerJoin('issues as i', 'i.id', 'a.issue_id')
    .innerJoin('projects as p', 'p.id', 'i.project_id')
    .select([
      'a.id',
      'a.round',
      'a.version',
      'i.key',
      'sr.service_title as service',
      'sr.public_summary as summary',
      'a.state',
      'a.created_at',
      'v.decision',
      'i.id as issue_id',
      'i.project_id',
      sql<string>`to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('time'),
    ])
    .where('v.user_id', '=', ctx.user_id)
    .where('sr.portal_id', '=', portal_id)
    .where('p.archived_at', 'is', null)
    .where('i.archived_at', 'is', null)
    .where('i.deleted_at', 'is', null)
}
function project(
  card: Awaited<ReturnType<ReturnType<typeof cards>['executeTakeFirstOrThrow']>>,
): PortalDecision {
  const { id, round, version, key, service, summary, state, decision, created_at } = card
  return {
    id,
    round,
    version: Number(version),
    key,
    service,
    summary,
    state,
    decision,
    created_at: created_at.toISOString(),
    can_vote: state === 'OPEN' && decision === null,
  }
}
export async function portalApprovals(
  tx: Tx,
  ctx: Context,
  secret: string,
  slug: string,
  input: { cursor?: string; limit?: number },
) {
  const portal = await requirePortal(tx, ctx, slug)
  const page = paging(ctx, secret, 'portal-approvals:' + portal.id, input)
  const cursor = page.position<{ time: string; id: string }>()
  const items = await cards(tx, ctx, portal.id)
    .$if(!!cursor, (q) =>
      q.where(sql<boolean>`(a.created_at,a.id)<(${cursor?.time}::timestamptz,${cursor?.id}::uuid)`),
    )
    .orderBy('a.created_at', 'desc')
    .orderBy('a.id', 'desc')
    .limit(page.size + 1)
    .execute()
  const result = page.finish(items, ({ time, id }) => ({ time, id }))
  return { ...result, data: result.data.map(project) }
}
async function cardById(tx: Tx, ctx: Context, slug: string, id: string) {
  const portal = await requirePortal(tx, ctx, slug)
  const current = await cards(tx, ctx, portal.id).where('a.id', '=', id).executeTakeFirst()
  if (!current) throw new Problem('NOT_FOUND')
  return current
}
export async function portalApproval(tx: Tx, ctx: Context, slug: string, id: string) {
  return project(await cardById(tx, ctx, slug, id))
}
export async function voteOnPortal(
  tx: Tx,
  ctx: Context,
  slug: string,
  id: string,
  input: Vote,
  version: number,
) {
  const current = await cardById(tx, ctx, slug, id)
  await lockProject(tx, ctx, current.project_id, true)
  const row = await tx
    .selectFrom('issues')
    .selectAll()
    .where('id', '=', current.issue_id)
    .where('project_id', '=', current.project_id)
    .forUpdate()
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  await cardById(tx, ctx, slug, id)
  const grant = {
    id: row.id,
    project_id: row.project_id,
    type_id: row.type_id,
    version: row.version,
    archived_at: null,
    role: 'viewer' as const,
    allows: [],
    denies: [],
    roles: [],
    permissions: [],
  }
  await recordVote(tx, ctx, { row, grant }, id, input, version)
  return portalApproval(tx, ctx, slug, id)
}
