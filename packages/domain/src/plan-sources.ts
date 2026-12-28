import { sql, type RawBuilder } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { SnapshotRelations } from '../../db/src/plans-schema.js'
import type { PlanOptions, PlanSource, Scenario } from '../../contracts/src/plan-model.js'
import type { Context } from './context.js'
import { boardSource, matchQuery } from './board-source.js'
import { getFilter } from './filters.js'
import { invalid, Problem } from './errors.js'
import { issueVisible, projectVisible } from './permissions.js'

// Build one ACL-scoped set. A project, its board, and a filter can all
// designate the same issue without allocating its estimate three times.
export async function collectSources(
  tx: Tx,
  ctx: Context,
  sources: PlanSource[],
  options: PlanOptions,
  instant: Date,
) {
  const projects = new Set<string>()
  const seen = new Set<string>()
  const predicates: RawBuilder<boolean>[] = []
  for (const { source_type, source_id } of sources) {
    const ref = source_type + '/' + source_id
    if (seen.has(ref)) invalid('sources', 'DUPLICATE')
    seen.add(ref)
    if (source_type === 'PROJECT') {
      projects.add(source_id)
      predicates.push(sql<boolean>`i.project_id=${source_id}::uuid`)
    } else if (source_type === 'BOARD') {
      const board = options.boards.find((b) => b.id === source_id)
      if (!board) throw new Problem('NOT_FOUND')
      projects.add(board.home_project_id)
      const source = await boardSource(tx, ctx, board, instant.toISOString())
      predicates.push(source.contains)
    } else {
      const filter = await getFilter(tx, ctx, source_id)
      predicates.push(await matchQuery(tx, ctx, filter.jql, instant.toISOString()))
    }
  }
  const rows = await tx
    .selectFrom('issues as i')
    .where(issueVisible(ctx))
    .where(sql<boolean>`(${sql.join(predicates, sql` or `)})`)
    .select(['i.project_id', 'i.id'])
    .orderBy('i.id')
    .limit(10001)
    .execute()
  if (rows.length > 10000) invalid('sources', 'LIMIT_EXCEEDED')
  for (const row of rows) projects.add(row.project_id)
  if (!projects.size) invalid('sources', 'PROJECT_REQUIRED')
  for (const project of projects) {
    const grant = options.projects.find((p) => p.id === project)
    if (!grant) throw new Problem('NOT_FOUND')
    if (!grant.can_manage) throw new Problem('FORBIDDEN')
  }
  return { project_ids: [...projects].sort(), issue_ids: rows.map((r) => r.id) }
}

function workRows(tx: Tx, ctx: Context, ids: string[]) {
  return tx
    .selectFrom('issues as i')
    .innerJoin('issue_types as typ', 'typ.id', 'i.type_id')
    .innerJoin('statuses as st', 'st.id', 'i.status_id')
    .innerJoin('priorities as pr', 'pr.id', 'i.priority_id')
    .leftJoin('portfolio_parents as pp', 'pp.issue_id', 'i.id')
    .select([
      'i.id as issue_id',
      'i.key',
      'i.summary',
      'i.project_id',
      'i.start_date',
      'i.due_date',
      'pr.code as priority',
      'pr.position as priority_order',
      'typ.level',
      'pp.parent_id as portfolio_id',
      sql<number>`i.version::float8`.as('version'),
      sql<number | null>`i.points::float8`.as('points'),
      sql<number | null>`i.original_seconds::float8`.as('seconds'),
      sql<boolean>`st.category='DONE' and i.resolution_id is not null`.as('done'),
      sql<
        string | null
      >`(select parent.id from public.issues parent where parent.id=i.parent_id and ${issueVisible(ctx, 'parent')})`.as(
        'parent_id',
      ),
    ])
    .where(issueVisible(ctx))
    .where(sql<boolean>`i.id=any(${ids}::uuid[])`)
    .orderBy('i.id')
    .execute()
}
type WorkRow = Awaited<ReturnType<typeof workRows>>[number]
export type LiveIssue = WorkRow & {
  team_id: string | null
  initiative_id: string | null
  dependencies: SnapshotRelations
}
function relation(row: WorkRow): SnapshotRelations {
  return {
    before: [],
    after: [],
    missing_before: false,
    missing_after: false,
    team_ids: [],
    ranks: {},
    sprint_ids: [],
    priority_order: row.priority_order,
  }
}

async function hierarchy(tx: Tx, ctx: Context, projects: string[], work: WorkRow[]) {
  const known = new Set(work.map((r) => r.issue_id))
  const extra: WorkRow[] = []
  let frontier = work
  while (frontier.length) {
    const ids = frontier.flatMap((r) => (r.parent_id && !known.has(r.parent_id) ? [r.parent_id] : []))
    if (!ids.length) break
    frontier = await workRows(tx, ctx, ids)
    for (const row of frontier) {
      known.add(row.issue_id)
      extra.push(row)
    }
  }
  const linked = [...work, ...extra].flatMap((row) => (row.portfolio_id ? [row.portfolio_id] : []))
  const initiatives = await tx
    .selectFrom('portfolio_initiatives as a')
    .innerJoin('projects as p', 'p.id', 'a.project_id')
    .where(projectVisible(ctx, 'p', true))
    .where(sql<boolean>`(a.project_id=any(${projects}::uuid[]) or a.id=any(${linked}::uuid[]))`)
    .select(['a.id', 'a.name', 'a.project_id'])
    .orderBy('a.name')
    .orderBy('a.id')
    .execute()
  const enabled = new Set(initiatives.map((a) => a.id))
  const parentOf = (row: WorkRow) =>
    row.level === 1 && row.portfolio_id && enabled.has(row.portfolio_id) ? row.portfolio_id : null
  const ancestors: Scenario['ancestors'] = extra.map((row) => ({
    issue_id: row.issue_id,
    key: row.key,
    summary: row.summary,
    level: row.level,
    parent_id: row.parent_id,
    initiative_id: parentOf(row),
  }))
  return { ancestors, initiatives, parentOf }
}

async function assignments(
  tx: Tx,
  ctx: Context,
  visible: Map<string, LiveIssue>,
  options: PlanOptions,
  instant: Date,
) {
  const byBoard = new Map<string, string[]>()
  for (const team of options.teams)
    if (team.board_id) {
      const ids = byBoard.get(team.board_id) ?? []
      ids.push(team.id)
      byBoard.set(team.board_id, ids)
    }
  if (!byBoard.size || !visible.size) return
  const issueIds = [...visible.keys()],
    boardIds = [...byBoard.keys()]
  const ranks = await tx
    .selectFrom('board_ranks')
    .select(['issue_id', 'board_id', 'rank_value'])
    .where(sql<boolean>`issue_id=any(${issueIds}::uuid[]) and board_id=any(${boardIds}::uuid[])`)
    .execute()
  const rank = new Map(ranks.map((r) => [r.board_id + '/' + r.issue_id, r.rank_value]))
  for (const board of options.boards) {
    const teams = byBoard.get(board.id)
    if (!teams) continue
    let ids: string[]
    if (board.filter_id) {
      try {
        const source = await boardSource(tx, ctx, board, instant.toISOString())
        const matches = await tx
          .selectFrom('issues as i')
          .select('i.id')
          .where(source.contains)
          .where(sql<boolean>`i.id=any(${issueIds}::uuid[])`)
          .execute()
        ids = matches.map((r) => r.id)
      } catch (error) {
        if (error instanceof Problem && error.code === 'NOT_FOUND') continue
        throw error
      }
    } else ids = [...visible.values()].filter((r) => r.project_id === board.project_id).map((r) => r.issue_id)
    for (const id of ids) {
      const row = visible.get(id)!
      const position = rank.get(board.id + '/' + id)
      row.dependencies.team_ids.push(...teams)
      if (position !== undefined) for (const team of teams) row.dependencies.ranks[team] = position
    }
  }
  const sprintIds = options.sprints.filter((s) => byBoard.has(s.board_id)).map((s) => s.id)
  const memberships = await tx
    .selectFrom('sprint_memberships')
    .select(['issue_id', 'sprint_id'])
    .where('left_at', 'is', null)
    .where(sql<boolean>`issue_id=any(${issueIds}::uuid[]) and sprint_id=any(${sprintIds}::uuid[])`)
    .orderBy('sprint_id')
    .execute()
  for (const { issue_id, sprint_id } of memberships)
    visible.get(issue_id)!.dependencies.sprint_ids.push(sprint_id)
  // A mapped team disambiguates overlapping boards, but never grants access
  // to an issue or makes it part of a board that does not contain it.
  const assigned = await sql<{ issue_id: string; team_id: string }>`select m.issue_id,w.team_id
    from public.import_mappings m join public.portfolio_work w
    using (tenant_id,source,connection_id,external_id)
    join public.import_origins o on o.tenant_id=m.tenant_id and o.id=m.connection_id
    join public.issues i on i.tenant_id=m.tenant_id and i.id=m.issue_id and i.project_id=o.project_id
    where m.issue_id=any(${issueIds}::uuid[])`.execute(tx)
  const teams = new Map(assigned.rows.map((r) => [r.issue_id, r.team_id]))
  for (const row of visible.values()) {
    const candidates = row.dependencies.team_ids.sort()
    const imported = teams.get(row.issue_id)
    if (imported && candidates.includes(imported)) row.dependencies.imported_team_id = imported
    row.team_id = row.dependencies.imported_team_id ?? (candidates.length === 1 ? candidates[0]! : null)
  }
}

async function dependencies(tx: Tx, ctx: Context, visible: Map<string, LiveIssue>) {
  const ids = [...visible.keys()]
  const links = await tx
    .selectFrom('issue_links')
    .select(['source_id', 'target_id'])
    .where('kind', '=', 'BLOCKS')
    .where(sql<boolean>`(source_id=any(${ids}::uuid[]) or target_id=any(${ids}::uuid[]))`)
    .orderBy('source_id')
    .orderBy('target_id')
    .execute()
  const outside = new Set<string>()
  for (const row of links)
    for (const id of [row.source_id, row.target_id]) if (!visible.has(id)) outside.add(id)
  const external = await tx
    .selectFrom('issues as i')
    .select([
      'i.id as issue_id',
      'i.key',
      'i.summary',
      'i.start_date',
      'i.due_date',
      sql<number>`i.version::float8`.as('version'),
    ])
    .where(issueVisible(ctx))
    .where(sql<boolean>`i.id=any(${[...outside]}::uuid[])`)
    .orderBy('i.id')
    .execute()
  const boundary = new Map(external.map((r) => [r.issue_id, r]))
  const edges = links.filter((link) => {
    const a = visible.get(link.source_id),
      b = visible.get(link.target_id)
    const source = a ?? boundary.get(link.source_id),
      target = b ?? boundary.get(link.target_id)
    if (b) {
      if (source)
        b.dependencies.before.push({
          issue_id: source.issue_id,
          due_date: source.due_date,
          version: source.version,
        })
      else b.dependencies.missing_before = true
    }
    if (a) {
      if (target)
        a.dependencies.after.push({
          issue_id: target.issue_id,
          start_date: target.start_date,
          version: target.version,
        })
      else a.dependencies.missing_after = true
    }
    return !!(source && target)
  })
  return { external, edges }
}

export async function liveIssues(
  tx: Tx,
  ctx: Context,
  workIds: string[],
  projectIds: string[],
  options: PlanOptions,
  instant = new Date(),
) {
  const work = (await workRows(tx, ctx, workIds)).filter((r) => projectIds.includes(r.project_id))
  const { initiatives, ancestors, parentOf } = await hierarchy(tx, ctx, projectIds, work)
  const visible = new Map<string, LiveIssue>()
  for (const row of work)
    visible.set(row.issue_id, {
      ...row,
      team_id: null,
      initiative_id: parentOf(row),
      dependencies: relation(row),
    })
  await assignments(tx, ctx, visible, options, instant)
  const links = await dependencies(tx, ctx, visible)
  return { visible, ancestors, initiatives, ...links }
}
export type LivePlan = Awaited<ReturnType<typeof liveIssues>>
