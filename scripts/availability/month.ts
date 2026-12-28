import { Temporal } from '@js-temporal/polyfill'
import { stages, type Observation } from './probe.js'

const minute = 60_000
const iso = (value: number) => new Date(value).toISOString()
export class MonthError extends Error {}

export function calendarMonth(month: string, zone = 'UTC', asOf = new Date()) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new MonthError('Укажите месяц в формате ГГГГ-ММ.')
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(zone))
    throw new MonthError('Укажите часовой пояс IANA.')
  const date = Temporal.PlainDate.from(month + '-01')
  function midnight(day: Temporal.PlainDate) {
    try {
      const ms = day.toZonedDateTime(zone).epochMilliseconds
      if (ms % minute !== 0) throw new Error()
      return ms
    } catch {
      throw new MonthError('Проверьте часовой пояс IANA и границы месяца.')
    }
  }
  const start = midnight(date)
  const end = midnight(date.add({ months: 1 }))
  const stop = Math.min(end, Math.floor(asOf.getTime() / minute) * minute)
  if (stop < start || !Number.isFinite(stop)) throw new MonthError('Указанный месяц ещё не начался.')
  const days = Array.from({ length: date.daysInMonth }, (_, index) => {
    const day = date.add({ days: index })
    return { date: day.toString(), start: midnight(day), end: midnight(day.add({ days: 1 })) }
  })
  return { month, zone, start, end, stop, days, generated_at: asOf.toISOString() }
}

type Period = ReturnType<typeof calendarMonth>
type Counters = { ok: number; failed: number; missing: number; pending: number; total: number }
function counters(): Counters {
  return { ok: 0, failed: 0, missing: 0, pending: 0, total: 0 }
}

function p95(values: number[]) {
  return values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] ?? null
}

export function availabilitySummary(
  period: Period,
  { target, items }: { target: string; items: Observation[] },
) {
  const byMinute = new Map<number, Observation>()
  for (const item of items) {
    const at = Math.floor(Date.parse(item.started_at) / minute) * minute
    if (
      item.target !== target ||
      !Number.isFinite(at) ||
      at < period.start ||
      at >= period.stop ||
      byMinute.has(at)
    )
      throw new MonthError('Обнаружена повторная минута, неверное время или другой контур.')
    byMinute.set(at, item)
  }
  const totals = counters()
  const intervals: {
    start: string
    end: string
    minutes: number
    type: 'failed' | 'missing'
    first_error: Observation['error']
    trace_id: string | null
  }[] = []
  const days = period.days.map((day) => {
    const count = counters()
    const durations: number[] = []
    for (let at = day.start; at < day.end; at += minute) {
      const item = byMinute.get(at)
      const type = at >= period.stop ? 'pending' : !item ? 'missing' : item.error ? 'failed' : 'ok'
      totals[type]++
      count[type]++
      totals.total++
      count.total++
      if (item) durations.push(item.duration_ms)
      if (type === 'failed' || type === 'missing') {
        const last = intervals.at(-1)
        if (last?.type === type && last.end === iso(at)) {
          last.minutes++
          last.end = iso(at + minute)
        } else {
          intervals.push({
            start: iso(at),
            end: iso(at + minute),
            minutes: 1,
            type,
            first_error: item?.error ?? null,
            trace_id: item?.trace_id ?? null,
          })
        }
      }
    }
    return { date: day.date, ...count, duration_p95_ms: p95(durations) }
  })
  const steps = stages.map((stage) => {
    const durations = items.flatMap((item) =>
      item.steps.filter((s) => s.stage === stage).map((s) => s.duration_ms),
    )
    return {
      stage,
      attempts: durations.length,
      errors: items.filter((item) => item.error?.stage === stage).length,
      duration_p95_ms: p95(durations),
    }
  })
  const budget = Math.floor(totals.total / 1000)
  const target_met = totals.pending || totals.missing ? null : totals.failed <= budget
  const status = totals.pending
    ? 'in_progress'
    : totals.missing
      ? 'incomplete'
      : target_met
        ? 'passed'
        : 'failed'
  return {
    schema: 1,
    target,
    generated_at: period.generated_at,
    month: period.month,
    time_zone: period.zone,
    start: iso(period.start),
    end: iso(period.end),
    observed_until: iso(period.stop),
    goal_percent: 99.9,
    allowed_failed_minutes: budget,
    target_met,
    status,
    minutes: totals,
    measured_minutes: items.length,
    observed_success_percent: items.length ? (100 * totals.ok) / items.length : null,
    duration_p95_ms: p95(items.map((item) => item.duration_ms)),
    logout_failures: items.filter((item) => item.logout === 'failed').length,
    steps,
    days,
    intervals,
  } as const
}
export type AvailabilitySummary = ReturnType<typeof availabilitySummary>
