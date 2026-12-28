import { developmentReadiness } from './development-read.js'
import { createHmac } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {
  ReleaseDecision,
  ReleasePublish,
  ReleaseReadiness,
  ReleaseSnapshot,
  ReleaseWarning,
} from '../../contracts/src/releases.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { canonicalJson } from './pagination.js'
import { issueVisible } from './permissions.js'
import { transfer } from './release-links.js'
import { asReleaseIssue, presentRelease, readRelease, releaseRows, type ReleaseRow } from './release-read.js'
import { checkPlanned, lockReleases, saveRelease } from './release-write.js'

async function calculate(tx: Tx, ctx: Context, secret: string, row: ReleaseRow, manage: boolean) {
  const fixed = tx
    .selectFrom('issue_releases')
    .select('issue_id')
    .where('kind', '=', 'FIX')
    .where('release_id', '=', row.id)
  const members = releaseRows(tx).where('i.id', 'in', fixed)
  const children = releaseRows(tx)
    .innerJoin('issue_types as it', 'it.id', 'i.type_id')
    .where('it.level', '=', -1)
    .where('i.parent_id', 'in', fixed)
    .where('i.deleted_at', 'is', null)
  const visible = issueVisible(ctx, 'i', false)
  const items = (await members.where(visible).orderBy('i.id').execute()).map(asReleaseIssue)
  const linked = await children.where(visible).select('i.parent_id').orderBy('i.id').execute()
  const counts = { TODO: 0, IN_PROGRESS: 0, DONE: 0 }
  for (const i of items) counts[i.category]++
  const open = items.filter((i) => i.category !== 'DONE')
  const unfinished = linked.filter((i) => i.category !== 'DONE')
  const warnings: ReleaseWarning[] = [
    ...open.map((i) => ({ id: 'OPEN/' + i.id, kind: 'OPEN' as const, issue_id: i.id, parent_id: null })),
    ...unfinished.map((i) => ({
      id: 'SUBTASK/' + i.id,
      kind: 'SUBTASK' as const,
      issue_id: i.id,
      parent_id: i.parent_id,
    })),
  ]
  const dev = await developmentReadiness(
    tx,
    ctx,
    row.project_id,
    items.map((issue) => issue.id),
  )
  const affected = new Set(dev?.warnings.map((w) => w.issue_id))
  if (dev) warnings.push(...dev.warnings)
  let preview_token = null
  if (manage && row.state === 'PLANNED' && !row.archived_at && !row.deleted_at) {
    // Never infer the size of the restricted part from the returned summary.
    const unavailable = sql<boolean>`not (${visible}) or i.archived_at is not null`
    if (
      !(await members.where(unavailable).executeTakeFirst()) &&
      !(await children.where(unavailable).executeTakeFirst())
    ) {
      const data = {
        action: 'release.publish',
        tenant: ctx.tenant_id,
        actor: ctx.user_id,
        access: ctx.access_revision,
        id: row.id,
        version: row.version,
        items,
        linked,
        warnings,
        incomplete: dev?.summary.incomplete,
      }
      preview_token = createHmac('sha256', secret).update(canonicalJson(data)).digest('hex')
    }
  }
  const review: ReleaseReadiness = {
    release: presentRelease(row),
    progress: items.length ? counts.DONE / items.length : null,
    counts,
    open,
    subtasks: unfinished.map(asReleaseIssue),
    warnings,
    ...(dev ? { development: { ...dev.summary, issues: items.filter((i) => affected.has(i.id)) } } : {}),
    preview_token,
  }
  return { review, items }
}
export async function releaseReadiness(tx: Tx, ctx: Context, secret: string, id: string) {
  const { row, canManage } = await readRelease(tx, ctx, id)
  if (row.deleted_at) throw new Problem('NOT_FOUND')
  return (await calculate(tx, ctx, secret, row, canManage)).review
}
export async function publishRelease(
  tx: Tx,
  ctx: Context,
  secret: string,
  id: string,
  version: number | undefined,
  input: ReleasePublish,
): Promise<ReleaseSnapshot> {
  const { source, target } = await lockReleases(tx, ctx, id, input.target_id)
  checkPlanned(source)
  // The exclusive project lock also serializes task creation and reparenting.
  // Rebuild the full review here; never accept client-supplied membership.
  const { review, items } = await calculate(tx, ctx, secret, source, true)
  if (!review.preview_token) throw new Problem('FORBIDDEN')
  if (!items.length) invalid('release', 'NO_ISSUES')
  if (review.preview_token !== input.preview_token) throw new Problem('CONFLICT')
  checkVersion(source.version, version)
  const acknowledged = new Set(input.acknowledged_ids)
  if (
    acknowledged.size !== review.warnings.length ||
    acknowledged.size !== input.acknowledged_ids.length ||
    review.warnings.some((w) => !acknowledged.has(w.id))
  )
    invalid('acknowledged_ids', 'WARNINGS_REQUIRED')
  const decision: ReleaseDecision = { open_policy: input.open_policy }
  let delivered = items
  if (input.open_policy === 'MOVE') {
    if (!target || !input.target_version || !review.open.length || input.reason)
      invalid('target_id', 'TARGET_REQUIRED')
    checkPlanned(target)
    checkVersion(target.version, input.target_version)
    delivered = items.filter((i) => i.category === 'DONE')
    if (!delivered.length) invalid('release', 'NO_ISSUES')
    await transfer(
      tx,
      ctx,
      source,
      target,
      review.open.map((i) => i.id),
    )
    await saveRelease(tx, ctx, target.id, 'membership')
    decision.target_id = target.id
    decision.target_version = input.target_version
  } else {
    if (input.target_id || input.target_version) invalid('target_id')
    if (review.open.length && !input.reason) invalid('reason', 'REASON_REQUIRED')
    if (input.reason) decision.reason = input.reason
  }
  const at = (await sql<{ at: Date }>`select date_trunc('milliseconds',clock_timestamp()) as at`.execute(tx))
    .rows[0]!.at
  const release = await saveRelease(tx, ctx, id, 'published', { state: 'RELEASED', released_at: at })
  const { warnings } = review
  await tx
    .insertInto('release_snapshots')
    .values({
      tenant_id: ctx.tenant_id,
      release_id: id,
      actor_id: ctx.user_id,
      created_at: at,
      decision,
      items: sql<ReleaseSnapshot['items']>`${JSON.stringify(delivered)}::jsonb`,
      warnings: sql<ReleaseWarning[]>`${JSON.stringify(warnings)}::jsonb`,
    })
    .execute()
  return {
    release,
    items: delivered,
    warnings,
    actor_id: ctx.user_id,
    created_at: at.toISOString(),
    decision,
  }
}
