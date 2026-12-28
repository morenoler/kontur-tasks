import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { PageQuery } from '../../contracts/src/access.js'
import type { Baseline, AnswerRecord } from '../../contracts/src/portfolio-model.js'
import type { Context } from './context.js'
import { issueVisible } from './permissions.js'
import { visiblePlans, planOptions } from './plan-access.js'
import { periodAccess, projectSchedule } from './portfolio-access.js'
import { paging } from './members.js'

function availableScenarios(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('plan_scenarios as sc')
    .select('sc.id')
    .where('sc.plan_id', 'in', visiblePlans(tx, ctx).clearSelect().select('pl.id'))
}

export async function baselineHistory(tx: Tx, ctx: Context, secret: string, id: string, input: PageQuery) {
  await periodAccess(tx, ctx, id)
  const page = paging(ctx, secret, 'portfolio.baselines', { ...input, id })
  const cursor = page.position<{ no: number; id: string }>()
  let query = tx
    .selectFrom('increment_baselines as b')
    .innerJoin('users as u', 'u.id', 'b.author_id')
    .where('b.increment_id', '=', id)
    .where('b.scenario_id', 'in', availableScenarios(tx, ctx))
    .selectAll('b')
    .select('u.name as author')
  if (cursor)
    query = query.where(sql<boolean>`(b.baseline_no,b.id)<(${cursor.no}::integer,${cursor.id}::uuid)`)
  const rows = await query
    .orderBy('b.baseline_no', 'desc')
    .orderBy('b.id', 'desc')
    .limit(page.size + 1)
    .execute()
  const list = page.finish(rows, (row) => ({ id: row.id, no: row.baseline_no }))
  const { teams } = await planOptions(tx, ctx)
  const project = await projectSchedule(
    tx,
    ctx,
    teams,
    list.data.flatMap((r) => r.items),
  )
  const data: Baseline[] = list.data.map((row) => ({
    id: row.id,
    author: { id: row.author_id, name: row.author },
    created_at: row.created_at.toISOString(),
    baseline_no: row.baseline_no,
    scenario_id: row.scenario_id,
    scenario_version: Number(row.scenario_version),
    start_date: row.start_date,
    end_date: row.end_date,
    epics: row.items.flatMap((item) => {
      const current = project(item)
      if (!current) return []
      return [
        {
          ...item,
          team_id: current.team_id,
          team_name: current.team_name,
          key: current.key,
          summary: current.summary,
        },
      ]
    }),
  }))
  return { ...list, data }
}

export async function answerHistory(tx: Tx, ctx: Context, secret: string, id: string, input: PageQuery) {
  await periodAccess(tx, ctx, id)
  const { teams } = await planOptions(tx, ctx)
  const page = paging(ctx, secret, 'portfolio.answers', { ...input, id })
  const cursor = page.position<{ at: string; id: string }>()
  // A free-text decision may mention any epic of the team as of that baseline.
  // Only full visibility of that scope allows the answer to enter a page.
  let query = tx
    .selectFrom('commitment_answers as a')
    .innerJoin('increment_baselines as b', (j) =>
      j.onRef('b.increment_id', '=', 'a.increment_id').onRef('b.baseline_no', '=', 'a.baseline_no'),
    )
    .innerJoin('users as u', 'u.id', 'a.author_id')
    .innerJoin('teams as t', 't.id', 'a.team_id')
    .where('a.increment_id', '=', id)
    .where('b.scenario_id', 'in', availableScenarios(tx, ctx))
    .where(sql<boolean>`a.team_id=any(${teams.map((team) => team.id)}::uuid[])`)
    .where(
      sql<boolean>`not exists(
      select 1 from jsonb_to_recordset(b.items) work(issue_id uuid,team_id uuid,included boolean)
      where work.team_id=a.team_id and work.included and not exists (
        select 1 from public.issues i join public.issue_types typ on typ.id=i.type_id
        where i.id=work.issue_id and typ.level=1 and ${issueVisible(ctx)}
      )
    )`,
    )
    .selectAll('a')
    .select(['u.name as author', 't.name as team', sql<string>`a.created_at::text`.as('stamp')])
  if (cursor)
    query = query.where(sql<boolean>`(a.created_at,a.id)<(${cursor.at}::timestamptz,${cursor.id}::uuid)`)
  const rows = await query
    .orderBy('a.created_at', 'desc')
    .orderBy('a.id', 'desc')
    .limit(page.size + 1)
    .execute()
  const list = page.finish(rows, (row) => ({ id: row.id, at: row.stamp }))
  const data: AnswerRecord[] = list.data.map((row) => ({
    id: row.id,
    baseline_no: row.baseline_no,
    team: { id: row.team_id, name: row.team },
    decision: row.state,
    author: { id: row.author_id, name: row.author },
    decided_at: row.created_at.toISOString(),
    note: row.note,
  }))
  return { ...list, data }
}
