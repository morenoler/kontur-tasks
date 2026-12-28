import type { Tx } from '../../db/src/index.js'
import type { AssetPageQuery, IssueAssets } from '../../contracts/src/assets.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { paging } from './members.js'
import { requireIssue } from './permissions.js'
import { lockIssue, recordIssueChange } from './issues.js'
import { requireAsset, requireRegistry, assetVisible } from './asset-access.js'
import { assetsById, assetBump, recordAsset } from './assets.js'

export async function issueAssets(
  tx: Tx,
  actor: Context,
  secret: string,
  id: string,
  query: AssetPageQuery,
): Promise<IssueAssets> {
  await requireRegistry(tx, actor)
  const issue = await requireIssue(tx, actor, id)
  if (issue.archived_at) throw new Problem('NOT_FOUND')
  const page = paging(actor, secret, 'asset.forIssue', { ...query, id, version: issue.version })
  const last = page.position<{ id: string }>()
  let rows = tx
    .selectFrom('issue_assets as f')
    .innerJoin('assets as a', 'a.id', 'f.asset_id')
    .select('a.id')
    .where('f.issue_id', '=', issue.id)
    .where(assetVisible(actor))
  if (last) rows = rows.where('a.id', '>', last.id)
  const matches = await rows
    .orderBy('a.id')
    .limit(page.size + 1)
    .execute()
  const assets = await assetsById(
    tx,
    actor,
    matches.map((row) => row.id),
  )
  return {
    ...page.finish(assets, (row) => ({ id: row.id })),
    issue_version: Number(issue.version),
    can_manage: issue.permissions.includes('issue.link'),
  }
}

export async function authorizeAssetField(tx: Tx, actor: Context, id: string, assetId: string) {
  await requireIssue(tx, actor, id, 'issue.link')
  await requireAsset(tx, actor, assetId)
}

// Оба объекта заблокированы вызывающей командой. В публичной истории задачи
// нет ключа актива или атрибутов, которые могут быть недоступны её читателю.
export async function setAssetField(
  tx: Tx,
  actor: Context,
  issueId: string,
  assetId: string,
  present: boolean,
  forLoan = false,
) {
  if (present) {
    const created = await tx
      .insertInto('issue_assets')
      .values({ tenant_id: actor.tenant_id, asset_id: assetId, issue_id: issueId })
      .onConflict((c) => c.doNothing())
      .returning('id')
      .executeTakeFirst()
    if (!created) {
      if (forLoan) return
      throw new Problem('CONFLICT')
    }
  } else {
    const open = await tx
      .selectFrom('asset_loans as loan')
      .innerJoin('service_requests as sr', 'sr.id', 'loan.request_id')
      .select('loan.id')
      .where('loan.asset_id', '=', assetId)
      .where('sr.issue_id', '=', issueId)
      .where('loan.returned_at', 'is', null)
      .executeTakeFirst()
    if (open) throw new Problem('CONFLICT')
    const deleted = await tx
      .deleteFrom('issue_assets')
      .where('asset_id', '=', assetId)
      .where('issue_id', '=', issueId)
      .returning('id')
      .executeTakeFirst()
    if (!deleted) throw new Problem('NOT_FOUND')
  }
  const changed = await tx
    .updateTable('issues')
    .set(assetBump)
    .where('id', '=', issueId)
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  await recordIssueChange(
    tx,
    actor,
    changed,
    present ? 'issue.asset_attached' : 'issue.asset_detached',
    {},
    {},
  )
}

export async function editIssueAssets(
  tx: Tx,
  actor: Context,
  secret: string,
  id: string,
  assetId: string,
  present: boolean,
  version?: number,
) {
  const asset = await requireAsset(tx, actor, assetId, 'read', true)
  const { row } = await lockIssue(tx, actor, id, 'issue.link', version)
  await setAssetField(tx, actor, row.id, asset.id, present)
  const updated = await tx
    .updateTable('assets')
    .set(assetBump)
    .where('id', '=', asset.id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await recordAsset(tx, actor, updated, present ? 'ISSUE_LINKED' : 'ISSUE_UNLINKED')
  return issueAssets(tx, actor, secret, id, {})
}
