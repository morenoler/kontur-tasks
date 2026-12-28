import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { PeriodRow } from '../../db/src/portfolio-schema.js'
import type { IncrementCard, IncrementQuery, ScheduledEpic } from '../../contracts/src/portfolio-model.js'
import type { Context } from './context.js'
import { getProgram } from './portfolio-programs.js'
import { issueVisible } from './permissions.js'
import { accessScenario, visiblePlans } from './plan-access.js'
import { Problem } from './errors.js'
import { paging } from './members.js'

export async function periodAccess(
  tx: Tx,
  ctx: Context,
  id: string,
  manage = false,
  lock: boolean | 'read' = false,
) {
  const ref = await tx
    .selectFrom('program_increments')
    .where('id', '=', id)
    .select(['scenario_id', 'program_id'])
    .executeTakeFirst()
  if (!ref) throw new Problem('NOT_FOUND')
  const program = await getProgram(tx, ctx, ref.program_id, manage ? 'manage' : 'read')
  const access = await accessScenario(tx, ctx, ref.scenario_id, manage, lock === true)
  let query = tx.selectFrom('program_increments').where('id', '=', id).selectAll()
  if (lock === 'read') query = query.forShare()
  else if (lock) query = query.forUpdate()
  const row = await query.executeTakeFirstOrThrow()
  if (row.scenario_id !== access.scenario.id) throw new Problem('CONFLICT')
  return { row, program, ...access }
}

export function periodCard(
  row: PeriodRow,
  scenario: { plan_id: string; name: string },
  can_manage: boolean,
): IncrementCard {
  return {
    id: row.id,
    name: row.name,
    version: Number(row.version),
    program_id: row.program_id,
    plan_id: scenario.plan_id,
    scenario_id: row.scenario_id,
    scenario_name: scenario.name,
    scenario_version: Number(row.scenario_version),
    start_date: row.start_date,
    end_date: row.end_date,
    baseline_no: row.baseline_no,
    can_manage,
  }
}
export async function increments(tx: Tx, ctx: Context, secret: string, input: IncrementQuery) {
  const program = await getProgram(tx, ctx, input.program_id)
  const page = paging(ctx, secret, 'portfolio.increments', input)
  const cursor = page.position<{ date: string; id: string }>()
  let query = tx
    .selectFrom('program_increments as p')
    .innerJoin('plan_scenarios as sc', 'sc.id', 'p.scenario_id')
    .innerJoin(visiblePlans(tx, ctx).as('allowed'), 'allowed.id', 'sc.plan_id')
    .where('p.program_id', '=', program.id)
    .selectAll('p')
    .select(['sc.name as scenario_name', 'sc.plan_id', 'allowed.can_manage'])
  if (cursor) query = query.where(sql<boolean>`(p.start_date,p.id)>(${cursor.date}::date,${cursor.id}::uuid)`)
  const rows = await query
    .orderBy('p.start_date')
    .orderBy('p.id')
    .limit(page.size + 1)
    .execute()
  const cards = rows.map((row) =>
    periodCard(row, { plan_id: row.plan_id, name: row.scenario_name }, program.can_manage && row.can_manage),
  )
  return page.finish(cards, (r) => ({ date: r.start_date, id: r.id }))
}

// Live dependencies are read using the same authorization as the issue screen.
// A missing predecessor must not affect the visible blocked flag or its count.
export async function visibleEpics(tx: Tx, ctx: Context, ids: string[]) {
  const rows = await tx
    .selectFrom('issues as i')
    .innerJoin('issue_types as it', 'it.id', 'i.type_id')
    .innerJoin('statuses as st', 'st.id', 'i.status_id')
    .where(issueVisible(ctx))
    .where('it.level', '=', 1)
    .where(sql<boolean>`i.id=any(${ids}::uuid[])`)
    .select(['i.id', 'i.key', 'i.summary', 'st.category'])
    .execute()
  return new Map(rows.map((row) => [row.id, row]))
}
export async function unresolved(tx: Tx, ctx: Context, epics: string[]) {
  const links = await tx
    .selectFrom('issue_links as l')
    .innerJoin('issues as i', 'i.id', 'l.source_id')
    .innerJoin('statuses as s', 's.id', 'i.status_id')
    .where(issueVisible(ctx))
    .where('s.category', '!=', 'DONE')
    .where('l.kind', '=', 'BLOCKS')
    .where(sql<boolean>`l.target_id=any(${epics}::uuid[])`)
    .select(['l.target_id', 'i.id', 'i.key', 'i.summary'])
    .orderBy('i.key')
    .orderBy('i.id')
    .execute()
  const result = new Map<string, { id: string; key: string; summary: string }[]>()
  for (const { target_id, ...ref } of links) {
    const group = result.get(target_id) ?? []
    group.push(ref)
    result.set(target_id, group)
  }
  return result
}

export async function projectSchedule(
  tx: Tx,
  ctx: Context,
  teams: { id: string; name: string }[],
  items: ScheduledEpic[],
) {
  const epics = await visibleEpics(tx, ctx, [...new Set(items.map((r) => r.issue_id))])
  const names = new Map(teams.map((t) => [t.id, t.name]))
  return (item: ScheduledEpic) => {
    const issue = epics.get(item.issue_id)
    if (!issue) return null
    const team_name = item.team_id ? (names.get(item.team_id) ?? null) : null
    return {
      ...item,
      key: issue.key,
      summary: issue.summary,
      team_name,
      team_id: team_name ? item.team_id : null,
      done: issue.category === 'DONE',
    }
  }
}
