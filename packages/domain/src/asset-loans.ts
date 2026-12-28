import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {
  AssetLoanInput,
  AssetReturnInput,
  AssetSearchQuery,
  AssetPageQuery,
} from '../../contracts/src/assets.js'
import type { Person } from '../../contracts/src/types.js'

import type { Context } from './context.js'
import { checkVersion, Problem } from './errors.js'
import { requireFeature } from './features.js'
import { issueVisible, requireIssue } from './permissions.js'
import { paging } from './members.js'
import { lockAccessibleIssue } from './issues.js'
import { agentRequest, requirePortalRequest } from './service-access.js'
import { requireAsset, requireAssetSchema } from './asset-access.js'
import { setAssetField } from './asset-issues.js'
import { assetBump, recordAsset, getAsset } from './assets.js'

const recipients = sql<Person[]>`(
 select coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',u.name) order by u.name,u.id),'[]'::jsonb)
 from public.customer_profiles c
 join public.memberships m on m.tenant_id=c.tenant_id and m.user_id=c.user_id
 join public.users u on u.id=m.user_id
 where c.tenant_id=r.tenant_id and c.brand_id=r.brand_id and c.active
   and m.state='ACTIVE' and m.role<>'guest' and u.state='ACTIVE' and u.email_verified_at is not null
   and not (u.form_service or u.rule_service)
   and (u.id=r.requester_id or exists(select from public.request_participants part
     where part.tenant_id=r.tenant_id and part.request_id=r.id and part.user_id=u.id)))`

// Если заявка уже направлялась на согласование, требуется утвердительное
// решение последнего раунда. Предыдущий разрешающий голос не переносится.
const accepted = sql<boolean>`coalesce((select vote.state='APPROVED' from public.approvals vote
 where vote.tenant_id=r.tenant_id and vote.issue_id=r.issue_id order by vote.round desc limit 1),
 not exists(select from public.approval_rules rule
   where rule.tenant_id=i.tenant_id and rule.workflow_version_id=i.workflow_version_id and rule.status_id=i.status_id))`

function requests(tx: Tx, actor: Context) {
  return tx
    .selectFrom('service_requests as r')
    .innerJoin('issues as i', 'i.id', 'r.issue_id')
    .innerJoin('project_access as access', 'access.project_id', 'r.project_id')
    .select(['r.id', 'i.key', 'r.public_summary as summary', recipients.as('recipients')])
    .where('access.user_id', '=', actor.user_id)
    .where('access.role', 'in', ['agent', 'project_admin'])
    .where(sql<boolean>`not ('issue.link'=any(access.denies))`)
    .where(issueVisible(actor))
}
export async function listAssetRequests(
  tx: Tx,
  actor: Context,
  secret: string,
  id: string,
  query: AssetSearchQuery,
) {
  await requireFeature(tx, actor, 'SERVICE')
  await requireAsset(tx, actor, id, 'write')
  const page = paging(actor, secret, 'asset.requests', { ...query, id })
  const cursor = page.position<{ key: string; id: string }>()
  let rows = requests(tx, actor).where(accepted).where('r.closed', '=', false)
  if (query.q)
    rows = rows.where(
      sql<boolean>`strpos(lower((i.key||' '||r.public_summary) COLLATE pg_catalog."pg_c_utf8"),${query.q.toLowerCase()})>0`,
    )
  if (cursor) rows = rows.where(sql<boolean>`(i.key,r.id)>(${cursor.key},${cursor.id}::uuid)`)
  const active = await tx
    .selectFrom(rows.as('eligible'))
    .selectAll()
    .where(sql<boolean>`jsonb_array_length(recipients)>0`)
    .orderBy('key')
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(active, ({ key, id }) => ({ key, id }))
}

export async function authorizeLoan(
  tx: Tx,
  actor: Context,
  id: string,
  input: AssetLoanInput | AssetReturnInput,
) {
  await requireFeature(tx, actor, 'SERVICE')
  await requireAsset(tx, actor, id, 'write')
  if ('request_id' in input) {
    const request = await agentRequest(tx, actor, input.request_id)
    await requireIssue(tx, actor, request.issue_id, 'issue.link')
    const visible = await requests(tx, actor).where('r.id', '=', request.id).executeTakeFirst()
    if (!visible?.recipients.some((p) => p.id === input.recipient_id.toLowerCase()))
      throw new Problem('NOT_FOUND')
  } else {
    const loan = await tx
      .selectFrom('asset_loans')
      .select('request_id')
      .where('id', '=', input.loan_id)
      .where('asset_id', '=', id)
      .executeTakeFirst()
    if (!loan) throw new Problem('NOT_FOUND')
    await agentRequest(tx, actor, loan.request_id)
  }
}

export async function issueLoan(
  tx: Tx,
  actor: Context,
  id: string,
  input: AssetLoanInput,
  version?: number,
  secret?: string,
) {
  const asset = await requireAsset(tx, actor, id, 'write', true)
  checkVersion(asset.version, version)
  await requireFeature(tx, actor, 'SERVICE')
  const schema = await requireAssetSchema(tx, actor, asset.schema_id, 'write')
  const type = schema.types.find((row) => row.id === asset.type_id)!
  if (asset.status !== 'AVAILABLE' || !type.statuses.includes('ASSIGNED')) throw new Problem('CONFLICT')
  const request = await agentRequest(tx, actor, input.request_id)
  await lockAccessibleIssue(tx, actor, request.issue_id, 'issue.link')
  await tx
    .selectFrom('service_requests')
    .select('id')
    .where('id', '=', request.id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  const allowed = await requests(tx, actor)
    .select([accepted.as('accepted'), 'r.closed'])
    .where('r.id', '=', request.id)
    .executeTakeFirst()
  const recipient_id = input.recipient_id.toLowerCase()
  if (!allowed || !allowed.recipients.some((person) => person.id === recipient_id))
    throw new Problem('NOT_FOUND')
  if (allowed.closed || !allowed.accepted) throw new Problem('CONFLICT')
  await setAssetField(tx, actor, request.issue_id, asset.id, true, true)
  await tx
    .insertInto('asset_loans')
    .values({
      tenant_id: actor.tenant_id,
      asset_id: asset.id,
      request_id: request.id,
      recipient_id,
      issued_by: actor.user_id,
      asset_key: asset.asset_key,
      type_name: type.name,
    })
    .execute()
  const updated = await tx
    .updateTable('assets')
    .set({ ...assetBump, status: 'ASSIGNED', owner_id: recipient_id })
    .where('id', '=', asset.id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await recordAsset(tx, actor, updated, 'ISSUED', { status: { before: asset.status, after: updated.status } })
  return getAsset(tx, actor, id, secret)
}
export async function returnLoan(
  tx: Tx,
  actor: Context,
  id: string,
  input: AssetReturnInput,
  version?: number,
  secret?: string,
) {
  const asset = await requireAsset(tx, actor, id, 'write', true)
  checkVersion(asset.version, version)
  await requireFeature(tx, actor, 'SERVICE')
  const loan = await tx
    .selectFrom('asset_loans')
    .selectAll()
    .where('asset_id', '=', asset.id)
    .where('id', '=', input.loan_id)
    .forUpdate()
    .executeTakeFirst()
  if (!loan) throw new Problem('NOT_FOUND')
  await agentRequest(tx, actor, loan.request_id)
  if (loan.returned_at || asset.status !== 'ASSIGNED') throw new Problem('CONFLICT')
  await tx
    .updateTable('asset_loans')
    .set({
      ...assetBump,
      returned_at: sql<Date>`clock_timestamp()`,
      returned_by: actor.user_id,
      disposition: input.disposition,
    })
    .where('id', '=', loan.id)
    .execute()
  const updated = await tx
    .updateTable('assets')
    .set({ ...assetBump, status: input.disposition, owner_id: null })
    .where('id', '=', asset.id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await recordAsset(tx, actor, updated, 'RETURNED', {
    status: { before: asset.status, after: updated.status },
  })
  return getAsset(tx, actor, id, secret)
}

export async function personalAssetLoans(
  tx: Tx,
  actor: Context,
  secret: string,
  slug: string,
  id: string,
  query: AssetPageQuery,
) {
  await requireFeature(tx, actor, 'ASSETS')
  await requireFeature(tx, actor, 'SERVICE')
  const { request } = await requirePortalRequest(tx, actor, slug, id)
  const page = paging(actor, secret, 'asset.portalLoans', { ...query, slug, id })
  const last = page.position<{ id: string }>()
  let rows = tx
    .selectFrom('asset_loans')
    .select(['id', 'asset_key', 'type_name', 'created_at', 'returned_at'])
    .where('request_id', '=', request.id)
    .where('recipient_id', '=', actor.user_id)
  if (last) rows = rows.where('id', '>', last.id)
  const result = await rows
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  const list = page.finish(result, (row) => ({ id: row.id }))
  return {
    ...list,
    data: list.data.map((row) => ({
      asset_key: row.asset_key,
      type_name: row.type_name,
      created_at: row.created_at.toISOString(),
      returned_at: row.returned_at?.toISOString() ?? null,
    })),
  }
}
