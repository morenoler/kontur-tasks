import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import { requireBoard } from './board-source.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { lockProject } from './issues.js'
import { issueVisible, requireProject } from './permissions.js'
import { readSprint } from './sprint-read.js'

export async function manageSprintBoard(tx: Tx, ctx: Context, id: string) {
  const board = await requireBoard(tx, ctx, id, 'sprint.manage')
  if (board.kind !== 'SCRUM') invalid('board_id', 'SCRUM_ONLY')
  return board
}

async function explicitProjects(tx: Tx, ctx: Context, ids: string[]) {
  if (!ids.length) return []
  const rows = await tx
    .selectFrom('issues as i')
    .select(['i.id', 'i.project_id'])
    .where('i.id', 'in', ids)
    .where(issueVisible(ctx))
    .execute()
  if (rows.length !== new Set(ids).size) throw new Problem('NOT_FOUND')
  const projects = [...new Set(rows.map((r) => r.project_id))]
  for (const project of projects) await requireProject(tx, ctx, project, 'sprint.manage')
  return projects
}

export async function authorizeSprint(
  tx: Tx,
  ctx: Context,
  id: string,
  other?: string,
  issues: string[] = [],
) {
  const { board } = await readSprint(tx, ctx, id, true)
  if (other) {
    const { sprint } = await readSprint(tx, ctx, other, true)
    if (other === id || sprint.board_id !== board.id) invalid('sprint_id', 'SAME_BOARD_REQUIRED')
  }
  await explicitProjects(tx, ctx, issues)
  return board
}

async function involved(tx: Tx, ids: string[]) {
  return (
    await tx
      .selectFrom('sprint_memberships as m')
      .innerJoin('issues as i', 'i.id', 'm.issue_id')
      .where('m.sprint_id', 'in', ids)
      .where('m.left_at', 'is', null)
      .select('i.project_id')
      .distinct()
      .execute()
  ).map((row) => row.project_id)
}

// Take the same project locks as issue creation before the board and sprint
// rows. Recheck dependencies after waiting so a new project never joins late.
export async function lockSprints(tx: Tx, ctx: Context, id: string, other?: string, issues: string[] = []) {
  const initial = await authorizeSprint(tx, ctx, id, other, issues)
  const ids = other ? [id, other] : [id]
  const projects = new Set([
    initial.home_project_id,
    ...(await involved(tx, ids)),
    ...(await explicitProjects(tx, ctx, issues)),
  ])
  for (const project of [...projects].sort()) await lockProject(tx, ctx, project, true)
  await tx
    .selectFrom('boards')
    .select('id')
    .where('id', '=', initial.id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  const rows = await tx
    .selectFrom('sprints')
    .selectAll()
    .where('id', 'in', ids)
    .orderBy('id')
    .forUpdate()
    .execute()
  const board = await requireBoard(tx, ctx, initial.id, 'sprint.manage')
  const affected = [...(await involved(tx, ids)), ...(await explicitProjects(tx, ctx, issues))]
  if (affected.some((project) => !projects.has(project))) throw new Problem('CONFLICT')
  const sprint = rows.find((row) => row.id === id)!
  const related = rows.find((row) => row.id === other)
  if (sprint.state === 'CLOSED' || related?.state === 'CLOSED' || board.kind !== 'SCRUM')
    throw new Problem('CONFLICT')
  return { sprint, related, board }
}

export async function participants(tx: Tx, ctx: Context, id: string, lock: boolean) {
  const members = tx
    .selectFrom('sprint_memberships')
    .select('issue_id')
    .where('sprint_id', '=', id)
    .where('left_at', 'is', null)
  let query = tx
    .selectFrom('issues as i')
    .innerJoin('issue_types as it', 'it.id', 'i.type_id')
    .innerJoin('statuses as st', 'st.id', 'i.status_id')
    .where((eb) =>
      eb.or([
        eb('i.id', 'in', members),
        eb.and([
          eb('it.level', '=', -1),
          eb('i.parent_id', 'in', members),
          eb('i.deleted_at', 'is', null),
          eb('i.archived_at', 'is', null),
        ]),
      ]),
    )
    .select([
      'i.id',
      'i.project_id',
      'i.version',
      'i.key',
      'i.summary',
      'it.level',
      'st.category',
      'i.resolution_id',
      issueVisible(ctx).as('visible'),
      sql<boolean>`(st.category='DONE' and i.resolution_id is not null)`.as('done'),
    ])
    .orderBy('i.id')
  if (lock) query = query.forUpdate('i')
  const rows = await query.execute()
  if (rows.some((r) => !r.visible)) throw new Problem('FORBIDDEN')
  const expected = await tx
    .selectFrom('sprint_memberships')
    .where('sprint_id', '=', id)
    .where('left_at', 'is', null)
    .select(sql<number>`count(*)::int`.as('count'))
    .executeTakeFirstOrThrow()
  if (rows.filter((r) => r.level === 0).length !== expected.count) throw new Problem('CONFLICT')
  for (const project of new Set(rows.map((r) => r.project_id)))
    await requireProject(tx, ctx, project, 'sprint.manage')
  return rows
}
