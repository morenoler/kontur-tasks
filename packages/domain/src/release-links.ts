import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ReleaseLinks, ReleaseMerge, ReleaseMergeReview } from '../../contracts/src/releases.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { getIssue } from './issue-read.js'
import { lockIssue, recordIssueChange } from './issues.js'
import { issueVisible } from './permissions.js'
import type { ReleaseRow } from './release-read.js'
import { checkDependencies, checkPlanned, lockReleases, saveRelease } from './release-write.js'

type Kind = 'FIX' | 'AFFECTS'
const groups = [
  ['FIX', 'fix_ids'],
  ['AFFECTS', 'affects_ids'],
] as const
async function links(tx: Tx, id: string) {
  const rows = await tx
    .selectFrom('issue_releases')
    .select(['release_id', 'kind'])
    .where('issue_id', '=', id)
    .orderBy('release_id')
    .execute()
  const pick = (kind: Kind) => rows.filter((r) => r.kind === kind).map((r) => r.release_id)
  return { fix_ids: pick('FIX'), affects_ids: pick('AFFECTS') }
}
async function change(
  tx: Tx,
  ctx: Context,
  project_id: string,
  issue_id: string,
  before: ReleaseLinks,
  after: ReleaseLinks,
) {
  const affected = new Set<string>()
  for (const [kind, key] of groups) {
    const remove = before[key].filter((id) => !after[key].includes(id))
    const add = after[key].filter((id) => !before[key].includes(id))
    if (remove.length)
      await tx
        .deleteFrom('issue_releases')
        .where('issue_id', '=', issue_id)
        .where('kind', '=', kind)
        .where('release_id', 'in', remove)
        .execute()
    if (add.length)
      await tx
        .insertInto('issue_releases')
        .values(
          add.map((release_id) => ({ tenant_id: ctx.tenant_id, project_id, issue_id, release_id, kind })),
        )
        .execute()
    for (const id of [...remove, ...add]) affected.add(id)
  }
  if (affected.size) {
    const issue = await tx
      .updateTable('issues')
      .set({ version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
      .where('id', '=', issue_id)
      .returning(['id', 'version'])
      .executeTakeFirstOrThrow()
    await recordIssueChange(tx, ctx, issue, 'issue.releases', before, after)
  }
  return affected
}

export async function replaceReleases(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number | undefined,
  input: ReleaseLinks,
) {
  const { row } = await lockIssue(tx, ctx, id, 'issue.edit', version, true)
  const before = await links(tx, id)
  const after = { fix_ids: [...input.fix_ids].sort(), affects_ids: [...input.affects_ids].sort() }
  const ids = [...new Set([...before.fix_ids, ...before.affects_ids, ...after.fix_ids, ...after.affects_ids])]
  if (!ids.length) return getIssue(tx, ctx, { id })
  const releases = await tx
    .selectFrom('releases')
    .selectAll()
    .where('id', 'in', ids)
    .where('project_id', '=', row.project_id)
    .where('deleted_at', 'is', null)
    .orderBy('id')
    .forUpdate()
    .execute()
  if (releases.length !== ids.length) invalid('releases', 'UNAVAILABLE')
  for (const r of releases) {
    for (const [kind, key] of groups) {
      const linked = before[key].includes(r.id),
        wanted = after[key].includes(r.id)
      if (linked === wanted) continue
      if (r.archived_at || (r.state === 'RELEASED' && (kind === 'FIX' || !wanted)))
        throw new Problem('CONFLICT')
    }
  }
  const affected = await change(tx, ctx, row.project_id, id, before, after)
  for (const release of affected) await saveRelease(tx, ctx, release, 'membership')
  return getIssue(tx, ctx, { id })
}

// Source and destination are locked. A merge rewrites both roles together.
// A publication moves only FIX on the reviewed open issues.
async function transferIds(tx: Tx, ctx: Context, source: ReleaseRow, open?: string[]) {
  let query = tx.selectFrom('issue_releases').select('issue_id').where('release_id', '=', source.id)
  if (open) query = query.where('kind', '=', 'FIX').where(sql<boolean>`issue_id=any(${open}::uuid[])`)
  const ids = (await query.distinct().orderBy('issue_id').execute()).map((r) => r.issue_id)
  if (!ids.length) return ids
  const issues = await tx
    .selectFrom('issues as i')
    .select('i.id')
    .where(sql<boolean>`i.id=any(${ids}::uuid[])`)
    .where(issueVisible(ctx))
    .orderBy('i.id')
    .forUpdate('i')
    .execute()
  if (issues.length !== ids.length) throw new Problem('FORBIDDEN')
  return ids
}

export async function transfer(
  tx: Tx,
  ctx: Context,
  source: ReleaseRow,
  target: ReleaseRow,
  open?: string[],
) {
  const ids = await transferIds(tx, ctx, source, open)
  const swap = (list: string[]) => [...new Set(list.map((id) => (id === source.id ? target.id : id)))].sort()
  for (const id of ids) {
    const before = await links(tx, id)
    await change(tx, ctx, source.project_id, id, before, {
      fix_ids: swap(before.fix_ids),
      affects_ids: open ? before.affects_ids : swap(before.affects_ids),
    })
  }
}
async function validateMerge(tx: Tx, source: ReleaseRow, target: ReleaseRow) {
  checkPlanned(source)
  checkPlanned(target)
  await checkDependencies(tx, source.id, true)
}

export async function previewMerge(
  tx: Tx,
  ctx: Context,
  id: string,
  targetId: string,
): Promise<ReleaseMergeReview> {
  const { source, target } = await lockReleases(tx, ctx, id, targetId)
  await validateMerge(tx, source, target!)
  // Count only after verifying visibility of every affected issue. Unrelated
  // members of the destination are excluded even from the matching query.
  const ids = await transferIds(tx, ctx, source)
  const links = ids.length
    ? await tx
        .selectFrom('issue_releases')
        .select(['issue_id', 'release_id', 'kind'])
        .where('release_id', 'in', [source.id, targetId])
        .where(sql<boolean>`issue_id=any(${ids}::uuid[])`)
        .execute()
    : []
  const impact = (kind: Kind) => {
    const existing = new Set(
      links.filter((row) => row.release_id === targetId && row.kind === kind).map((row) => row.issue_id),
    )
    let added = 0,
      duplicates = 0
    for (const link of links) {
      if (link.release_id !== source.id || link.kind !== kind) continue
      if (existing.has(link.issue_id)) duplicates++
      else added++
    }
    return { added, duplicates }
  }
  const ref = (release: ReleaseRow) => ({
    id: release.id,
    name: release.name,
    version: Number(release.version),
  })
  return {
    source: ref(source),
    target: ref(target!),
    issue_count: ids.length,
    fix: impact('FIX'),
    affects: impact('AFFECTS'),
  }
}
export async function mergeReleases(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number | undefined,
  input: ReleaseMerge,
) {
  const { source, target } = await lockReleases(tx, ctx, id, input.target_id)
  checkVersion(source.version, version)
  checkVersion(target!.version, input.target_version)
  await validateMerge(tx, source, target!)
  await transfer(tx, ctx, source, target!)
  await saveRelease(tx, ctx, id, 'merged', {
    merged_into_id: target!.id,
    deleted_at: sql<Date>`clock_timestamp()`,
  })
  return saveRelease(tx, ctx, target!.id, 'membership')
}
