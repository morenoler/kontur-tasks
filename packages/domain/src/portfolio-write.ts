import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { PeriodRow } from '../../db/src/portfolio-schema.js'
import type { PeriodInput, TeamAnswer } from '../../contracts/src/portfolio-model.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { accessScenario, planOptions } from './plan-access.js'
import { readBase } from './plan-snapshots.js'
import { getProgram, portfolioEvent } from './portfolio-programs.js'
import { periodAccess, visibleEpics } from './portfolio-access.js'
import { scheduleFor, saveBaseline, readyForCommitment } from './portfolio-sync.js'

async function assertVisible(tx: Tx, ctx: Context, ids: string[]) {
  if ((await visibleEpics(tx, ctx, ids)).size !== ids.length) throw new Problem('NOT_FOUND')
}

export async function authorizePeriod(
  tx: Tx,
  ctx: Context,
  input: PeriodInput,
  program?: string,
  id?: string,
) {
  if (id) {
    const { row } = await periodAccess(tx, ctx, id, true)
    await assertVisible(tx, ctx, row.epic_ids)
  } else await getProgram(tx, ctx, program!, 'manage')
  await accessScenario(tx, ctx, input.scenario_id, true)
  await assertVisible(tx, ctx, input.epic_ids)
}

export async function savePeriod(
  tx: Tx,
  ctx: Context,
  input: PeriodInput,
  programId?: string,
  id?: string,
  version?: number,
) {
  const scenario = await accessScenario(tx, ctx, input.scenario_id, true, true)
  checkVersion(scenario.scenario.version, input.scenario_version)
  const program_id =
    programId ??
    (
      await tx
        .selectFrom('program_increments')
        .where('id', '=', id!)
        .select('program_id')
        .executeTakeFirstOrThrow()
    ).program_id
  await getProgram(tx, ctx, program_id, 'manage')
  const prior = id
    ? await tx
        .selectFrom('program_increments')
        .where('id', '=', id)
        .selectAll()
        .forUpdate()
        .executeTakeFirstOrThrow()
    : undefined
  if (prior) {
    checkVersion(prior.version, version)
    await assertVisible(tx, ctx, prior.epic_ids)
  }
  const { start_date, end_date, name, scenario_id, scenario_version } = input
  if (start_date > end_date || start_date < scenario.plan.start_date || end_date > scenario.plan.end_date)
    invalid('end_date', 'OUTSIDE_PLAN')
  const epic_ids = input.epic_ids.map((value) => value.toLowerCase()).sort()
  const state = await readBase(tx, scenario)
  const items = scheduleFor(state, epic_ids)
  if (items.some((item) => !item.included)) invalid('epic_ids', 'NOT_IN_SCENARIO')
  await assertVisible(tx, ctx, epic_ids)
  const teams = new Set((await planOptions(tx, ctx)).teams.map((team) => team.id))
  if (items.some((item) => !item.team_id || !teams.has(item.team_id))) invalid('epic_ids', 'TEAM_REQUIRED')
  const fields = { name, scenario_id, scenario_version, start_date, end_date, epic_ids }
  const newBaseline =
    !prior ||
    prior.scenario_id !== scenario_id.toLowerCase() ||
    prior.start_date !== start_date ||
    prior.end_date !== end_date ||
    prior.epic_ids.join() !== epic_ids.join()
  const row: PeriodRow = prior
    ? await tx
        .updateTable('program_increments')
        .where('id', '=', prior.id)
        .set({
          ...fields,
          baseline_no: prior.baseline_no + (newBaseline ? 1 : 0),
          updated_at: new Date(),
          version: sql`version+1`,
        })
        .returningAll()
        .executeTakeFirstOrThrow()
    : await tx
        .insertInto('program_increments')
        .values({ ...fields, tenant_id: ctx.tenant_id, program_id })
        .returningAll()
        .executeTakeFirstOrThrow()
  if (newBaseline)
    await saveBaseline(
      tx,
      ctx,
      row,
      items,
      !!prior && (prior.start_date !== start_date || prior.end_date !== end_date),
    )
  await portfolioEvent(tx, ctx, 'program_increment', row, prior ? 'updated' : 'created')
  return { id: row.id, version: Number(row.version) }
}

export async function authorizeAnswer(tx: Tx, ctx: Context, id: string, team: string, lock = false) {
  const { row } = await periodAccess(tx, ctx, id, false, lock)
  let query = tx
    .selectFrom('team_commitments as c')
    .innerJoin('teams as t', 't.id', 'c.team_id')
    .where('c.increment_id', '=', id)
    .where('c.team_id', '=', team)
    .where('c.state', '!=', 'WITHDRAWN')
    .selectAll('c')
    .select('t.owner_id')
  if (lock) query = query.forUpdate('c')
  const reply = await query.executeTakeFirst()
  if (!reply || !(await planOptions(tx, ctx)).teams.some((t) => t.id === reply.team_id))
    throw new Problem('NOT_FOUND')
  await assertVisible(
    tx,
    ctx,
    reply.items.map((item) => item.issue_id),
  )
  if (reply.owner_id !== ctx.user_id) throw new Problem('FORBIDDEN')
  return { row, reply }
}

export async function answerCommitment(
  tx: Tx,
  ctx: Context,
  id: string,
  input: TeamAnswer,
  version?: number,
) {
  const { row, reply } = await authorizeAnswer(tx, ctx, id, input.team_id, true)
  checkVersion(reply.version, version)
  if (input.decision === 'CONFIRMED' && !reply.items.every((item) => readyForCommitment(row, item)))
    invalid('decision', 'DATES_REQUIRED')
  const decided_at = new Date()
  const common = { state: input.decision, baseline_no: row.baseline_no, note: input.note ?? null }
  const result = await tx
    .updateTable('team_commitments')
    .where('id', '=', reply.id)
    .set({
      ...common,
      scenario_version: row.scenario_version,
      decided_by: ctx.user_id,
      decided_at,
      updated_at: decided_at,
      version: sql`version+1`,
    })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  await tx
    .insertInto('commitment_answers')
    .values({
      ...common,
      tenant_id: ctx.tenant_id,
      increment_id: id,
      team_id: reply.team_id,
      created_at: decided_at,
      author_id: ctx.user_id,
    })
    .execute()
  const changed = await tx
    .updateTable('program_increments')
    .where('id', '=', id)
    .set({ version: sql`version+1`, updated_at: decided_at })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  await portfolioEvent(tx, ctx, 'team_commitment', result, input.decision.toLowerCase())
  await portfolioEvent(tx, ctx, 'program_increment', changed, 'answered')
  return { id: result.id, version: Number(result.version) }
}
