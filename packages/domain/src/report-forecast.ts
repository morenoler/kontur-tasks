import { Temporal } from '@js-temporal/polyfill'
import type { ForecastResult } from '../../contracts/src/analytics.js'
import { type Period, type Timeline, replay } from './report-series.js'
import type { Observation } from './report-flow.js'

type Membership = {
  member: boolean
  estimate: number | null
  done: boolean
}
export function forecast(
  changes: Observation[],
  p: Period,
  target: { id: string; name: string; created_at: Date },
  unit: Timeline['unit'],
) {
  const today = Temporal.Instant.fromEpochMilliseconds(p.endExclusive)
    .toZonedDateTimeISO(p.timezone)
    .toPlainDate()
  const cutoff = today.subtract({ days: today.dayOfWeek - 1 })
  const fourWeeksAgo = cutoff.subtract({ weeks: 4 })
  const weeks = Array.from({ length: 4 }, (_, i) => {
    const left = fourWeeksAgo.add({ weeks: i })
    return {
      start: left.toString(),
      from: left.toZonedDateTime(p.timezone).epochMilliseconds,
      until: left.add({ weeks: 1 }).toZonedDateTime(p.timezone).epochMilliseconds,
      amount: 0,
    }
  })
  const scale = unit === 'POINTS' ? 100 : 1
  const history = new Map<string, Membership>()
  const timeline: Timeline = {
    id: target.id,
    name: target.name,
    unit,
    start: null,
    finish: null,
    changes: [],
  }
  let pos = 0
  function advance(end: number, weekStart?: number) {
    const closed = new Map<string, number>()
    while (pos < changes.length && changes[pos]!.at.getTime() < end) {
      const e = changes[pos++]!
      const prev = history.get(e.issue_id) ?? { member: false, estimate: null, done: false }
      const next = {
        member: e.member ?? prev.member,
        done: e.done ?? prev.done,
        estimate: unit === 'COUNT' ? 1 : e.estimate === undefined ? prev.estimate : e.estimate,
      }
      history.set(e.issue_id, next)
      if (!next.done) closed.delete(e.issue_id)
      if (next.done && !prev.done && next.member && weekStart !== undefined && e.at.getTime() >= weekStart)
        closed.set(e.issue_id, Math.round((next.estimate ?? 0) * scale))
      if (!prev.member && !next.member) continue
      const kind = !next.member
        ? 'LEAVE'
        : !prev.member
          ? 'JOIN'
          : prev.estimate !== next.estimate
            ? 'REESTIMATE'
            : 'STATUS'
      timeline.changes.push({
        issue_id: e.issue_id,
        at: e.at,
        kind,
        value: next.member ? { done: next.done, estimate: next.estimate } : null,
      })
    }
    let n = 0
    for (const [key, value] of closed) if (history.get(key)!.member) n += value
    return n
  }
  advance(weeks[0]!.from)
  for (const week of weeks) week.amount = advance(week.until, week.from)
  advance(p.endExclusive)
  const calculated = replay(timeline, p)
  const sorted = weeks.map((w) => w.amount).sort((a, b) => a - b)
  const medianTwice = sorted[1]! + sorted[2]!
  const { remaining } = calculated.series.totals
  const missing = Array.from(history.values()).some((e) => e.member && !e.done && e.estimate === null)
  const short = target.created_at.getTime() > weeks[0]!.from
  const reason = missing
    ? 'UNKNOWN_ESTIMATES'
    : remaining === 0
      ? null
      : short
        ? 'SHORT_HISTORY'
        : medianTwice === 0
          ? 'NO_THROUGHPUT'
          : null
  const result: ForecastResult = {
    remaining,
    median: medianTwice / (2 * scale),
    weeks: weeks.map((w) => ({ start: w.start, amount: w.amount / scale })),
    reason,
    remaining_weeks: reason
      ? null
      : remaining === 0
        ? 0
        : Math.ceil((2 * Math.round(remaining * scale)) / medianTwice),
  }
  return { ...calculated, forecast: result }
}
