import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { PeriodRow } from '../../db/src/portfolio-schema.js'
import type { ScheduledEpic } from '../../contracts/src/portfolio-model.js'
import type { Context } from './context.js'
import type { PlanState } from './plan-snapshots.js'
import { canonicalJson } from './pagination.js'
import { portfolioEvent } from './portfolio-programs.js'

type Dates = Pick<PeriodRow, 'start_date' | 'end_date'>
type Selection = Pick<PlanState, 'base' | 'proposals'>

export function readyForCommitment(period: Dates, item: ScheduledEpic) {
  return !!(
    item.included &&
    item.team_id &&
    item.start_date &&
    item.due_date &&
    item.start_date >= period.start_date &&
    item.due_date <= period.end_date &&
    item.start_date <= item.due_date
  )
}

// Always compare the complete selected scenario. A reader's filtered projection
// must never drop another team's scope from a saved commitment.
export function scheduleFor({ base, proposals }: Selection, ids: string[]): ScheduledEpic[] {
  return ids
    .slice()
    .sort()
    .map((issue_id) => {
      const row = base.get(issue_id)
      const values = { ...row?.values, ...proposals.get(issue_id)?.changes }
      return {
        issue_id,
        included: !!row && values.included === true,
        team_id: values.team_id ?? null,
        start_date: values.start_date ?? null,
        due_date: values.due_date ?? null,
        points: row?.points ?? null,
        seconds: row?.seconds ?? null,
      }
    })
}
export function teamScopes(items: ScheduledEpic[]) {
  const teams = new Map<string, ScheduledEpic[]>()
  for (const item of items) {
    if (!item.team_id || !item.included) continue
    const scope = teams.get(item.team_id) ?? []
    scope.push(item)
    teams.set(item.team_id, scope)
  }
  return teams
}
export async function saveBaseline(
  tx: Tx,
  ctx: Context,
  period: PeriodRow,
  items: ScheduledEpic[],
  windowChanged = false,
) {
  const { id: increment_id, baseline_no, scenario_id, scenario_version, start_date, end_date } = period
  const tenant_id = ctx.tenant_id
  await tx
    .insertInto('increment_baselines')
    .values({
      tenant_id,
      increment_id,
      baseline_no,
      scenario_id,
      scenario_version,
      start_date,
      end_date,
      author_id: ctx.user_id,
      items: JSON.stringify(items),
    })
    .execute()
  const current = await tx
    .selectFrom('team_commitments')
    .where('increment_id', '=', increment_id)
    .orderBy('team_id')
    .selectAll()
    .forUpdate()
    .execute()
  const next = teamScopes(items)
  const byTeam = new Map(current.map((r) => [r.team_id, r]))
  const ids = new Set([...byTeam.keys(), ...next.keys()])
  for (const team_id of [...ids].sort()) {
    const prior = byTeam.get(team_id),
      scope = next.get(team_id) ?? []
    if (!scope.length && prior?.state === 'WITHDRAWN') continue
    if (prior && !windowChanged && canonicalJson(scope) === canonicalJson(prior.items)) continue
    const state = scope.length ? ('PENDING' as const) : ('WITHDRAWN' as const)
    const fields = {
      baseline_no,
      scenario_version,
      state,
      items: JSON.stringify(scope),
      decided_by: null,
      decided_at: null,
      note: null,
    }
    const row = prior
      ? await tx
          .updateTable('team_commitments')
          .where('id', '=', prior.id)
          .set({ ...fields, updated_at: new Date(), version: sql`version+1` })
          .returning(['id', 'version'])
          .executeTakeFirstOrThrow()
      : await tx
          .insertInto('team_commitments')
          .values({ tenant_id, increment_id, team_id, ...fields })
          .returning(['id', 'version'])
          .executeTakeFirstOrThrow()
    await portfolioEvent(tx, ctx, 'team_commitment', row, scope.length ? 'requested' : 'withdrawn')
  }
}

// Called after P3 writes its snapshot/deltas and before commit. Scenario locks
// precede increment locks for all writers. A -> B -> A cannot revive an old vote.
export async function syncCommitments(
  tx: Tx,
  ctx: Context,
  state: Selection,
  scenario: { id: string; version: string },
) {
  const periods = await tx
    .selectFrom('program_increments')
    .selectAll()
    .where('scenario_id', '=', scenario.id)
    .orderBy('id')
    .forUpdate()
    .execute()
  for (const period of periods) {
    const items = scheduleFor(state, period.epic_ids)
    const prior = await tx
      .selectFrom('increment_baselines')
      .where('increment_id', '=', period.id)
      .where('baseline_no', '=', period.baseline_no)
      .select('items')
      .executeTakeFirstOrThrow()
    if (canonicalJson(prior.items) === canonicalJson(items)) continue
    const revision = await tx
      .updateTable('program_increments')
      .where('id', '=', period.id)
      .set({
        scenario_version: scenario.version,
        version: sql`version+1`,
        baseline_no: period.baseline_no + 1,
        updated_at: new Date(),
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    await saveBaseline(tx, ctx, revision, items)
    await portfolioEvent(tx, ctx, 'program_increment', revision, 'rescheduled')
  }
}
