import type { Tx } from '../../db/src/index.js'
import { sql } from 'kysely'
import type { Context } from './context.js'
import { lockAccess } from './access.js'
import { agentRequest, requirePortalRequest } from './service-access.js'
import { getPortalRequest, getAgentRequest, myOrganizations } from './service-read.js'
import { verifyUsers } from './service-profiles.js'
import { audit } from './audit.js'
import { requireIssue } from './permissions.js'
import { invalid, Problem, checkVersion } from './errors.js'
import type { ServiceShare } from '../../contracts/src/service.js'
async function lockSharing(tx: Tx, ctx: Context, id: string) {
  await lockAccess(tx, ctx)
  const row = await tx
    .selectFrom('service_requests')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return row
}
async function setSharing(tx: Tx, ctx: Context, id: string, org: string | null) {
  const updated = await tx
    .updateTable('service_requests')
    .set({ shared_org_id: org, version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
    .where('id', '=', id)
    .where(sql<boolean>`shared_org_id IS DISTINCT FROM ${org}::uuid`)
    .executeTakeFirst()
  if (updated.numUpdatedRows)
    await audit(tx, ctx, {
      target_type: 'service_request',
      target_id: id,
      action: 'request.sharing_changed',
      changes: { shared: org !== null },
    })
}
export async function customerShare(
  tx: Tx,
  ctx: Context,
  slug: string,
  id: string,
  org: string | null,
  version: number,
) {
  await lockSharing(tx, ctx, id)
  const { request } = await requirePortalRequest(tx, ctx, slug, id)
  if (request.requester_id !== ctx.user_id) throw new Problem('FORBIDDEN')
  checkVersion(request.version, version)
  if (org && !(await myOrganizations(tx, ctx, request.brand_id)).some((o) => o.id === org))
    invalid('shared_org_id')
  await setSharing(tx, ctx, id, org)
  return getPortalRequest(tx, ctx, slug, id)
}
export async function agentShare(tx: Tx, ctx: Context, id: string, body: ServiceShare, version: number) {
  const current = await lockSharing(tx, ctx, id)
  const r = await agentRequest(tx, ctx, id)
  await requireIssue(tx, ctx, r.issue_id, 'issue.edit')
  checkVersion(Number(current.version) + Number(current.assignment_revision), version)
  const { shared_org_id, participant_ids } = body
  await verifyUsers(tx, r.brand_id, participant_ids)
  if (shared_org_id) {
    const valid = await tx
      .selectFrom('customer_orgs as o')
      .innerJoin('customer_org_members as m', 'm.org_id', 'o.id')
      .select('o.id')
      .where('o.brand_id', '=', r.brand_id)
      .where('o.id', '=', shared_org_id)
      .where('o.active', '=', true)
      .where('m.user_id', '=', r.requester_id)
      .executeTakeFirst()
    if (!valid) invalid('shared_org_id')
  }
  await setSharing(tx, ctx, id, shared_org_id)
  await tx.deleteFrom('request_participants').where('request_id', '=', id).execute()
  if (participant_ids.length)
    await tx
      .insertInto('request_participants')
      .values(
        participant_ids.map((user_id) => ({
          tenant_id: ctx.tenant_id,
          brand_id: r.brand_id,
          request_id: id,
          user_id,
        })),
      )
      .execute()
  await tx
    .updateTable('service_requests')
    .set({ assignment_revision: sql<string>`assignment_revision+1` })
    .where('id', '=', id)
    .execute()
  await audit(tx, ctx, {
    target_type: 'service_request',
    target_id: id,
    action: 'request.participants',
    changes: { count: participant_ids.length },
  })
  return getAgentRequest(tx, ctx, id)
}
