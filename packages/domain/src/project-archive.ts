import { sql } from 'kysely'
import type { ArchiveImpact } from '../../contracts/src/projects.js'
import type { PageQuery } from '../../contracts/src/access.js'
import type { Tx } from '../../db/src/index.js'
import { invalidateAccess, lockAccess } from './access.js'
import type { Context } from './context.js'
import { checkVersion, Problem } from './errors.js'
import { issueRows } from './issue-read.js'
import { paging } from './members.js'
import { issueVisible, permissionsFor, requireProject } from './permissions.js'
import { getProject, projectEvent } from './projects.js'
import { busyProject } from './job-store.js'

/** Verify the underlying grant even on a replay after archive/restore. Project
 * writes remain disabled while archived, except for this state transition. */
export async function requireArchiveManager(tx: Tx, ctx: Context, id: string) {
  const project = await requireProject(tx, ctx, id)
  if (!permissionsFor(project).includes('project.configure')) throw new Problem('FORBIDDEN')
  return project
}

export async function archiveImpact(tx: Tx, ctx: Context, id: string): Promise<ArchiveImpact> {
  const project = await requireArchiveManager(tx, ctx, id)
  const result = await tx
    .selectFrom('issues as i')
    .select(sql<number>`count(*)::int`.as('count'))
    .where('i.project_id', '=', id)
    .where(issueVisible(ctx, 'i', 'archived-project'))
    .executeTakeFirstOrThrow()
  return {
    id,
    version: Number(project.version),
    archived: !!project.archived_at,
    visible_issues: result.count,
  }
}

export async function changeArchive(tx: Tx, ctx: Context, id: string, version: number, archive: boolean) {
  await lockAccess(tx, ctx)
  await requireArchiveManager(tx, ctx, id)
  const project = await tx
    .selectFrom('projects')
    .select(['id', 'archived_at', 'version'])
    .where('id', '=', id)
    .forNoKeyUpdate()
    .executeTakeFirstOrThrow()
  checkVersion(project.version, version)
  if (!!project.archived_at === archive) throw new Problem('CONFLICT')
  if (archive) await busyProject(tx, [id], 'archive')
  // The project is the read-only boundary. Do not rewrite issue timestamps,
  // history or the independent archive flags of previously hidden records.
  const saved = await tx
    .updateTable('projects')
    .set({
      archived_at: archive ? sql<Date>`clock_timestamp()` : null,
      updated_at: sql<Date>`clock_timestamp()`,
      version: sql<string>`version+1`,
    })
    .where('id', '=', id)
    .returning('version')
    .executeTakeFirstOrThrow()
  await invalidateAccess(tx, ctx)
  await projectEvent(tx, ctx, id, saved.version, archive ? 'project.archived' : 'project.restored', {
    archived: archive,
  })
  return getProject(tx, ctx, id)
}

export async function archivedIssues(tx: Tx, ctx: Context, secret: string, id: string, query: PageQuery) {
  const project = await requireProject(tx, ctx, id)
  if (!project.archived_at) throw new Problem('CONFLICT')
  const page = paging(ctx, secret, 'archived-issues/' + id, query)
  const cursor = page.position<{ at: string; id: string }>()
  let rows = issueRows(tx, ctx, 'archived-project').where('i.project_id', '=', id)
  if (cursor)
    rows = rows.where(sql<boolean>`(i.updated_at,i.id)<(${cursor.at}::timestamptz,${cursor.id}::uuid)`)
  const result = await rows
    .orderBy('i.updated_at', 'desc')
    .orderBy('i.id', 'desc')
    .limit(page.size + 1)
    .execute()
  return page.finish(result, (row) => ({ at: row.updated_at, id: row.id }))
}
