import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { SprintCreate, SprintEdit, SprintPlan, SprintDates } from '../../contracts/src/sprints.js'
import { audit } from './audit.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { lockProject } from './issues.js'
import { lockSprints, manageSprintBoard, participants } from './sprint-lock.js'
import { sprintRef, sprintSummary, type SprintBoard, type Iteration } from './sprint-read.js'

export const touch = { updated_at: sql<Date>`clock_timestamp()`, version: sql<string>`version+1` }
export async function timestamp(tx: Tx) {
  return (await sql<{ at: Date }>`select date_trunc('milliseconds',clock_timestamp()) as at`.execute(tx))
    .rows[0]!.at
}

export async function announce(tx: Tx, ctx: Context, row: Iteration, event: string) {
  await audit(tx, ctx, {
    action: 'sprint.' + event,
    target_id: row.id,
    target_type: 'sprint',
    changes: { state: row.state, board_id: row.board_id },
  })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'sprint',
    aggregate_id: row.id,
    event_type: 'sprint.' + event,
    aggregate_version: row.version,
    correlation_id: ctx.trace_id,
  })
}

export async function snapshot(
  tx: Tx,
  ctx: Context,
  sprint: Iteration,
  kind: 'START' | 'JOIN' | 'LEAVE' | 'FINISH',
  at: Date,
  ids?: string[],
) {
  if (sprint.state !== 'ACTIVE' || ids?.length === 0) return
  const measure = sql`public.sprint_measure(i,${sprint.estimate_unit}::text)`
  await sql`insert into public.sprint_events(tenant_id,sprint_id,issue_id,event_type,occurred_at,before_data,after_data)
    select m.tenant_id,m.sprint_id,i.id,${kind}::text,${at}::timestamptz,
      ${kind === 'LEAVE' ? measure : sql`null::jsonb`},${kind === 'LEAVE' ? sql`null::jsonb` : measure}
    from public.sprint_memberships m join public.issues i on i.tenant_id=m.tenant_id and i.id=m.issue_id
    where m.tenant_id=${ctx.tenant_id}::uuid and m.sprint_id=${sprint.id}::uuid and m.left_at is null
    ${ids ? sql`and i.id=any(${ids}::uuid[])` : sql``}
    order by i.id`.execute(tx)
}

function period(start: string | Date | null, end: string | Date | null) {
  const starts_at = start ? new Date(start) : null
  const ends_at = end ? new Date(end) : null
  if (!!starts_at !== !!ends_at || (starts_at && ends_at && !(starts_at < ends_at)))
    invalid('ends_at', 'AFTER_START')
  return { starts_at, ends_at }
}

export async function insertSprint(tx: Tx, ctx: Context, board: SprintBoard, input: SprintPlan) {
  const row = await tx
    .insertInto('sprints')
    .values({
      tenant_id: ctx.tenant_id,
      board_id: board.id,
      name: input.name,
      goal: input.goal,
      ...period(input.starts_at, input.ends_at),
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await announce(tx, ctx, row, 'created')
  return row
}

export async function createSprint(tx: Tx, ctx: Context, input: SprintCreate) {
  const initial = await manageSprintBoard(tx, ctx, input.board_id)
  await lockProject(tx, ctx, initial.home_project_id)
  await tx
    .selectFrom('boards')
    .select('id')
    .where('id', '=', initial.id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  const board = await manageSprintBoard(tx, ctx, input.board_id)
  return sprintRef(await insertSprint(tx, ctx, board, input), board)
}

export async function editSprint(tx: Tx, ctx: Context, id: string, input: SprintEdit, version?: number) {
  const { sprint, board } = await lockSprints(tx, ctx, id)
  checkVersion(sprint.version, version)
  if (sprint.state === 'ACTIVE' && ('name' in input || 'starts_at' in input)) invalid('state', 'ACTIVE')
  const dates = period(
    input.starts_at === undefined ? sprint.starts_at : input.starts_at,
    input.ends_at === undefined ? sprint.ends_at : input.ends_at,
  )
  const row = await tx
    .updateTable('sprints')
    .set({ ...touch, ...dates, name: input.name, goal: input.goal })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await announce(tx, ctx, row, 'edited')
  return sprintRef(row, board)
}

export async function startSprint(tx: Tx, ctx: Context, id: string, input: SprintDates, version?: number) {
  const { sprint, board } = await lockSprints(tx, ctx, id)
  checkVersion(sprint.version, version)
  if (sprint.state !== 'PLANNED') throw new Problem('CONFLICT')
  const dates = period(input.starts_at, input.ends_at)
  if (!board.parallel_sprints) {
    const active = await tx
      .selectFrom('sprints')
      .select('id')
      .where('board_id', '=', board.id)
      .where('state', '=', 'ACTIVE')
      .executeTakeFirst()
    if (active) throw new Problem('CONFLICT')
  }
  const rows = await participants(tx, ctx, id, true)
  if (!rows.length || rows.some((r) => r.level === 0 && r.category === 'DONE')) throw new Problem('CONFLICT')
  const started_at = await timestamp(tx)
  const updated = await tx
    .updateTable('sprints')
    .set({ ...touch, ...dates, started_at, state: 'ACTIVE', estimate_unit: board.estimate_unit })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await snapshot(tx, ctx, updated, 'START', started_at)
  await announce(tx, ctx, updated, 'started')
  return sprintSummary(tx, ctx, updated, board)
}
