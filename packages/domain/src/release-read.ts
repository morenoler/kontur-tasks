import { visibleDevelopmentObjects } from './development-read.js'
import { sql, type Selectable } from 'kysely'
import type { DB, Tx } from '../../db/src/index.js'
import type {
  IssueReleases,
  Release,
  ReleaseDetail,
  ReleaseIssue,
  ReleaseItems,
  ReleaseList,
  ReleaseSnapshot,
} from '../../contracts/src/releases.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { paging } from './members.js'
import { issueVisible, requireProject } from './permissions.js'

export type ReleaseRow = Selectable<DB['releases']>
export function presentRelease(row: ReleaseRow): Release {
  return {
    id: row.id,
    version: Number(row.version),
    project_id: row.project_id,
    name: row.name,
    description: row.description,
    start_date: row.start_date,
    target_date: row.target_date,
    state: row.state,
    released_at: row.released_at?.toISOString() ?? null,
    archived_at: row.archived_at?.toISOString() ?? null,
    merged_into_id: row.merged_into_id,
  }
}
export async function readRelease(tx: Tx, ctx: Context, id: string, manage = false) {
  const row = await tx.selectFrom('releases').selectAll().where('id', '=', id).executeTakeFirst()
  // Keep the preflight independent of current state for safe command replays.
  if (!row || (!manage && row.deleted_at && !row.merged_into_id)) throw new Problem('NOT_FOUND')
  const grant = await requireProject(tx, ctx, row.project_id, manage ? 'release.manage' : 'project.view')
  return { row, canManage: grant.permissions.includes('release.manage') }
}
export async function listReleases(tx: Tx, ctx: Context, secret: string, id: string, input: ReleaseList) {
  await requireProject(tx, ctx, id)
  const page = paging(ctx, secret, 'releases/' + id, input)
  const last = page.position<{ name: string; id: string }>()
  let q = tx
    .selectFrom('releases')
    .selectAll()
    .where('project_id', '=', id)
    .where('deleted_at', 'is', null)
    .where('archived_at', input.archived === 'true' ? 'is not' : 'is', null)
  if (input.state) q = q.where('state', '=', input.state)
  if (last)
    q = q.where(sql<boolean>`(name,id)>(${last.name}::text COLLATE pg_catalog."pg_c_utf8",${last.id}::uuid)`)
  const rows = await q
    .orderBy('name')
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(presentRelease), (r) => ({ name: r.name, id: r.id }))
}
export async function issueReleaseRefs(tx: Tx, id: string): Promise<IssueReleases> {
  const rows = await tx
    .selectFrom('issue_releases as m')
    .innerJoin('releases as r', 'r.id', 'm.release_id')
    .select(['r.id', 'r.name', 'r.state', 'r.archived_at', 'm.kind'])
    .where('m.issue_id', '=', id)
    .orderBy('r.name')
    .orderBy('r.id')
    .execute()
  const result: IssueReleases = { fix: [], affects: [] }
  for (const { kind, archived_at, ...ref } of rows)
    result[kind === 'FIX' ? 'fix' : 'affects'].push({
      ...ref,
      archived_at: archived_at?.toISOString() ?? null,
    })
  return result
}
export function releaseRows(tx: Tx) {
  return tx
    .selectFrom('issues as i')
    .innerJoin('statuses as st', 'st.id', 'i.status_id')
    .select(['i.id', 'i.key', 'i.summary', 'i.status_id', 'i.version', 'i.resolution_id', 'st.category'])
}
export function asReleaseIssue(row: Omit<ReleaseIssue, 'version'> & { version: string }): ReleaseIssue {
  return {
    id: row.id,
    key: row.key,
    summary: row.summary,
    version: Number(row.version),
    status_id: row.status_id,
    category: row.category,
    resolution_id: row.resolution_id,
  }
}
async function snapshot(
  tx: Tx,
  ctx: Context,
  release: Release,
  manager: boolean,
): Promise<ReleaseSnapshot | null> {
  if (release.state !== 'RELEASED') return null
  const { actor_id, created_at, items, warnings, decision } = await tx
    .selectFrom('release_snapshots')
    .selectAll()
    .where('release_id', '=', release.id)
    .executeTakeFirstOrThrow()
  const ids = new Set([
    ...items.map((i) => i.id),
    ...warnings.flatMap((w) => (w.parent_id ? [w.issue_id, w.parent_id] : [w.issue_id])),
  ])
  const visible = new Set(
    (
      await tx
        .selectFrom('issues as i')
        .select('i.id')
        .where(sql<boolean>`i.id=any(${[...ids]}::uuid[])`)
        .where(issueVisible(ctx, 'i', false))
        .execute()
    ).map((r) => r.id),
  )
  const objects = await visibleDevelopmentObjects(
    tx,
    ctx,
    release.project_id,
    warnings.flatMap((w) => (w.object_id ? [w.object_id] : [])),
  )
  return {
    release,
    actor_id,
    created_at: created_at.toISOString(),
    items: items.filter((i) => visible.has(i.id)),
    warnings: warnings.filter(
      (w) =>
        (!w.object_id || objects.has(w.object_id)) &&
        visible.has(w.issue_id) &&
        (!w.parent_id || visible.has(w.parent_id)),
    ),
    decision: manager && ids.size === visible.size ? decision : { open_policy: decision.open_policy },
  }
}
export async function getRelease(
  tx: Tx,
  ctx: Context,
  secret: string,
  id: string,
  input: ReleaseItems,
): Promise<ReleaseDetail> {
  const { row, canManage } = await readRelease(tx, ctx, id)
  const kind = input.kind ?? 'FIX'
  const page = paging(ctx, secret, 'release/' + id, input)
  const last = page.position<{ id: string }>()
  let query = releaseRows(tx)
    .innerJoin('issue_releases as m', 'm.issue_id', 'i.id')
    .where('m.release_id', '=', id)
    .where('m.kind', '=', kind)
    .where(issueVisible(ctx, 'i', false))
  if (last) query = query.where('i.id', '>', last.id)
  const rows = await query
    .orderBy('i.id')
    .limit(page.size + 1)
    .execute()
  const release = presentRelease(row)
  return {
    ...page.finish(rows.map(asReleaseIssue), (r) => ({ id: r.id })),
    kind,
    release,
    snapshot: await snapshot(tx, ctx, release, canManage),
  }
}
