import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Increment, Commitment } from '../../contracts/src/portfolio-model.js'
import type { Context } from './context.js'
import { periodAccess, periodCard, projectSchedule, unresolved } from './portfolio-access.js'
import { planOptions } from './plan-access.js'
import { readyForCommitment } from './portfolio-sync.js'

export async function getPeriod(tx: Tx, ctx: Context, id: string): Promise<Increment> {
  // Read the scope and the team responses from the same baseline even when
  // a scenario is being revised concurrently.
  const { program, plan, scenario, row } = await periodAccess(tx, ctx, id, false, 'read')
  const current = await tx
    .selectFrom('increment_baselines')
    .where('increment_id', '=', id)
    .where('baseline_no', '=', row.baseline_no)
    .select('items')
    .executeTakeFirstOrThrow()
  const { teams } = await planOptions(tx, ctx)
  const project = await projectSchedule(tx, ctx, teams, current.items)
  const items = current.items.map(project).filter((value) => value !== null)
  const blockers = await unresolved(
    tx,
    ctx,
    items.map((item) => item.issue_id),
  )
  const epics = items.map((item) => {
    const before = blockers.get(item.issue_id) ?? []
    return { ...item, ready: readyForCommitment(row, item), blocked: before.length > 0, blockers: before }
  })
  const visible = new Map(epics.map((epic) => [epic.issue_id, epic.team_id]))
  const rows = await tx
    .selectFrom('team_commitments as c')
    .innerJoin('teams as t', 't.id', 'c.team_id')
    .leftJoin('users as u', 'u.id', 'c.decided_by')
    .where('c.increment_id', '=', id)
    .selectAll('c')
    .select(['t.name', 't.owner_id', 'u.name as actor', sql<number>`c.version::float8`.as('etag')])
    .orderBy('t.name')
    .orderBy('t.id')
    .execute()
  const commitments: Commitment[] = []
  for (const entry of rows) {
    if (entry.state === 'WITHDRAWN' || !entry.items.every((i) => visible.get(i.issue_id) === entry.team_id))
      continue
    commitments.push({
      id: entry.id,
      version: entry.etag,
      state: entry.state,
      baseline_no: entry.baseline_no,
      team: { id: entry.team_id, name: entry.name },
      can_decide: entry.owner_id === ctx.user_id,
      scenario_version: Number(entry.scenario_version),
      epic_ids: entry.items.map((item) => item.issue_id),
      decided_at: entry.decided_at?.toISOString() ?? null,
      note: entry.note,
      decided_by: entry.actor && entry.decided_by ? { id: entry.decided_by, name: entry.actor } : null,
    })
  }
  const canManage = program.can_manage && plan.can_manage && items.length === current.items.length
  return { ...periodCard(row, scenario, canManage), epics, commitments }
}
