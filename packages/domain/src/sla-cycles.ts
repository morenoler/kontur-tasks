import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { CycleRow } from '../../db/src/service-sla-schema.js'
import type { SlaCalendar, SlaCycle, SlaPolicy } from '../../contracts/src/service-queues.js'
import type { Context } from './context.js'
import { emitEvent } from './events.js'
import { SlaCalendarClock, readSlaClock, type SlaInterval } from './sla-calendar.js'
import type { SlaRule } from './sla-policy.js'

type CycleEvent = Pick<Context, 'tenant_id' | 'trace_id'> & { user_id: string | null }
type CycleRecord = CycleRow & {
  policy_version: string
  policy: SlaPolicy
  calendar: SlaCalendar
  history: { started_at: string; ended_at: string | null }[]
}

// Правило, интервалы и результат читаются из одного снимка PostgreSQL.
// Закрытый цикл возвращается без повторной интерпретации календаря.
export function cycles(tx: Tx) {
  return tx
    .selectFrom('sla_cycles as c')
    .innerJoin('sla_policies as p', 'p.id', 'c.policy_id')
    .innerJoin('service_calendars as cal', 'cal.id', 'p.calendar_id')
    .selectAll('c')
    .select([
      'p.version as policy_version',
      'p.definition as policy',
      'cal.definition as calendar',
      sql<CycleRecord['history']>`case when c.finished_at is null then
        coalesce((select jsonb_agg(jsonb_build_object('started_at',a.started_at,'ended_at',a.ended_at)
          order by a.started_at,a.ended_at nulls last,a.id)
          from public.sla_intervals a where a.tenant_id=c.tenant_id and a.cycle_id=c.id),'[]'::jsonb)
        else '[]'::jsonb end`.as('history'),
    ])
}
const intervalsOf = (record: CycleRecord): SlaInterval[] =>
  record.history.map(({ started_at, ended_at }) => ({
    started_at: new Date(started_at),
    ended_at: ended_at ? new Date(ended_at) : null,
  }))

export async function readCycles(tx: Tx, requestIds: string[], now: Date, latest = true) {
  const result = new Map<string, SlaCycle[]>()
  if (!requestIds.length) return result
  const records = await cycles(tx)
    .where(sql<boolean>`c.request_id=any(${requestIds}::uuid[])`)
    .$if(latest, (q) => q.distinctOn(['c.request_id', 'c.metric']))
    .orderBy('c.request_id')
    .orderBy('c.metric')
    .orderBy('c.cycle_no', 'desc')
    .execute()
  const clocks = new Map<string, SlaCalendarClock>()
  for (const record of records) {
    const { id, request_id, cycle_no, policy_id, metric, target_seconds, state } = record
    let elapsed_seconds = Number(record.elapsed_seconds),
      breached = record.breached_at
    if (state === 'RUNNING') {
      if (!clocks.has(policy_id)) clocks.set(policy_id, new SlaCalendarClock(record.calendar))
      const clock = clocks.get(policy_id)!
      elapsed_seconds = Math.floor(
        intervalsOf(record).reduce(
          (sum, time) => sum + clock.elapsedMs(time.started_at, time.ended_at ?? now),
          0,
        ) / 1000,
      )
      if (!breached && elapsed_seconds > target_seconds) breached = record.next_check_at
    }
    const cycle: SlaCycle = {
      id,
      metric,
      cycle_no,
      policy_version: Number(record.policy_version),
      calendar: record.calendar.code,
      state,
      target_seconds,
      elapsed_seconds,
      remaining_seconds: target_seconds - elapsed_seconds,
      started_at: record.started_at.toISOString(),
      finished_at: record.finished_at?.toISOString() ?? null,
      due_at: record.due_at?.toISOString() ?? null,
      breached_at: breached?.toISOString() ?? null,
      breached: Boolean(breached),
    }
    const list = result.get(request_id) ?? []
    list.push(cycle)
    result.set(request_id, list)
  }
  return result
}

async function announce(tx: Tx, who: CycleEvent, row: CycleRow, event: string, event_seq = 1) {
  return emitEvent(tx, {
    tenant_id: who.tenant_id,
    actor_id: who.user_id,
    aggregate_type: 'sla_cycle',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_seq,
    event_type: 'sla.' + event,
    correlation_id: who.trace_id,
    payload: { request_id: row.request_id, metric: row.metric, cycle_no: row.cycle_no },
  })
}

async function openInterval(tx: Tx, cycle: CycleRow, started_at: Date) {
  await tx
    .insertInto('sla_intervals')
    .values({ tenant_id: cycle.tenant_id, cycle_id: cycle.id, started_at, ended_at: null })
    .execute()
}

export async function startCycle(
  tx: Tx,
  who: CycleEvent,
  request: { id: string; project_id: string; status_id: string },
  rule: SlaRule,
  cycle_no: number,
  at: Date,
) {
  const { metric, target_seconds, pause_status_ids } = rule.definition
  const paused = pause_status_ids.includes(request.status_id)
  const clock = new SlaCalendarClock(rule.calendar)
  const timing = readSlaClock(clock, target_seconds, paused ? [] : [{ started_at: at, ended_at: null }], at)
  const row = await tx
    .insertInto('sla_cycles')
    .values({
      tenant_id: who.tenant_id,
      project_id: request.project_id,
      request_id: request.id,
      metric,
      cycle_no,
      policy_id: rule.id,
      state: paused ? 'PAUSED' : 'RUNNING',
      target_seconds,
      started_at: at,
      finished_at: null,
      ...timing,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  if (!paused) await openInterval(tx, row, at)
  await announce(tx, who, row, 'started')
}

// Вызывается под блокировкой строки цикла. Таймер восстанавливает расход из
// интервалов, поэтому повторная доставка не прибавляет уже учтённое время.
export async function updateCycle(
  tx: Tx,
  who: CycleEvent,
  current: CycleRecord,
  state: CycleRow['state'],
  at: Date,
) {
  const intervals = intervalsOf(current)
  if (current.state === 'RUNNING' && state !== 'RUNNING') {
    await tx
      .updateTable('sla_intervals')
      .set({ ended_at: at, updated_at: sql<Date>`clock_timestamp()`, version: sql<string>`version+1` })
      .where('cycle_id', '=', current.id)
      .where('ended_at', 'is', null)
      .returning('id')
      .executeTakeFirstOrThrow()
    intervals.at(-1)!.ended_at = at
  } else if (current.state === 'PAUSED' && state === 'RUNNING') {
    await openInterval(tx, current, at)
    intervals.push({ started_at: at, ended_at: null })
  }
  const clock = new SlaCalendarClock(current.calendar)
  const timing = readSlaClock(clock, current.target_seconds, intervals, at)
  const completed = state === 'COMPLETED'
  const updated = await tx
    .updateTable('sla_cycles')
    .set({
      ...timing,
      state,
      finished_at: completed ? at : null,
      due_at: completed ? (timing.due_at ?? current.due_at) : timing.due_at,
      updated_at: sql<Date>`clock_timestamp()`,
      version: sql<string>`version+1`,
    })
    .where('id', '=', current.id)
    .returningAll()
    .executeTakeFirstOrThrow()
  const breached = updated.breached_at && !current.breached_at
  if (breached) await announce(tx, who, updated, 'breached')
  if (state !== current.state)
    await announce(
      tx,
      who,
      updated,
      completed ? 'completed' : state === 'RUNNING' ? 'resumed' : 'paused',
      breached ? 2 : 1,
    )
  return Boolean(breached)
}
