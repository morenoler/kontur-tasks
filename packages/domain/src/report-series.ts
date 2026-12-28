import { Temporal } from '@js-temporal/polyfill'
import type {
  ReportPoint,
  ReportQuery,
  ReportSeries,
  ReportSegment,
  ReportTotals,
} from '../../contracts/src/reports.js'
import { maxReportDays } from '../../contracts/src/reports.js'
import { invalid } from './errors.js'
import { dateAt, dateRange } from './time.js'

export type Measure = { estimate: number | null; done: boolean }
export interface Change {
  issue_id: string
  at: Date
  kind: 'START' | 'JOIN' | 'LEAVE' | 'REESTIMATE' | 'STATUS' | 'PROGRESS' | 'FINISH'
  value: Measure | null
}
export interface Timeline {
  id: string
  name: string
  unit: ReportSeries['unit']
  start: Date | null
  finish: Date | null
  changes: Change[]
}

export function reportPeriod(query: ReportQuery, asOf: Date) {
  try {
    const { start, end } = dateRange(query.from, query.to, query.timezone)
    const first = Temporal.PlainDate.from(query.from)
    const last = Temporal.PlainDate.from(query.to)
    // Bound the number of plotted dates, including leap years.
    if (last.since(first).days > maxReportDays) invalid('to', 'PERIOD_TOO_LONG')
    const endExclusive = Math.min(asOf.getTime() + 1, Date.parse(end))
    const days: { day: string; end: number }[] = []
    for (let d = first; Temporal.PlainDate.compare(d, last) <= 0; d = d.add({ days: 1 })) {
      const next = d.add({ days: 1 }).toZonedDateTime(query.timezone).epochMilliseconds
      if (next >= endExclusive) break
      days.push({ day: d.toString(), end: next })
    }
    return { from: Date.parse(start), endExclusive, days, timezone: query.timezone }
  } catch (error) {
    if (error instanceof RangeError) invalid('period', 'DATE_OR_ZONE')
    throw error
  }
}
export type Period = ReturnType<typeof reportPeriod>

// A single ordered pass over the event stream. Calendar boundaries use the
// report zone, not 24-hour offsets. Integer hundredths keep point deltas exact.
export function replay(timeline: Timeline, period: Period) {
  const { start, finish, changes } = timeline
  const members = new Map<string, Measure>()
  const removed = new Set<string>()
  const points: ReportPoint[] = []
  const markers: ReportSeries['markers'] = []
  const end = Math.min(period.endExclusive - 1, finish?.getTime() ?? Infinity)
  const scale = timeline.unit === 'POINTS' ? 100 : 1
  let scope = 0,
    done = 0,
    missing = 0,
    pos = 0
  function accumulate(item: Measure, direction: number) {
    if (item.estimate === null) {
      missing += direction
      return
    }
    const amount = Math.round(item.estimate * scale) * direction
    scope += amount
    if (item.done) done += amount
  }
  function totals(): ReportTotals {
    return {
      scope: scope / scale,
      done: done / scale,
      remaining: (scope - done) / scale,
      unestimated: missing,
      count: members.size,
    }
  }
  function point(phase: ReportPoint['phase'], at: Date, date?: string) {
    const iso = at.toISOString()
    points.push({ at: iso, phase, date: date ?? dateAt(iso, period.timezone), ...totals() })
  }
  function apply(event: Change) {
    const { issue_id, kind, value, at } = event
    const old = members.get(issue_id)
    if (old) accumulate(old, -1)
    if (value) {
      members.set(issue_id, value)
      removed.delete(issue_id)
      accumulate(value, 1)
    } else {
      members.delete(issue_id)
      removed.add(issue_id)
    }
    if ((kind === 'JOIN' || kind === 'LEAVE' || kind === 'REESTIMATE') && at.getTime() >= period.from)
      markers.push({
        kind,
        at: at.toISOString(),
        issue_id,
        before: old?.estimate ?? null,
        after: value?.estimate ?? null,
      })
  }
  function advance(limit: number) {
    while (pos < changes.length && changes[pos]!.at.getTime() < limit) apply(changes[pos++]!)
  }
  if (start) {
    while (changes[pos]?.kind === 'START') apply(changes[pos++]!)
    point('START', start)
  }
  const plan = start ? scope / scale : null
  for (const { day, end: boundary } of period.days) {
    if (start && boundary <= start.getTime()) continue
    if (boundary > end + 1) break
    advance(boundary)
    point('DAY', new Date(boundary - 1), day)
  }
  advance(end + 1)
  const final = !!finish && finish.getTime() === end
  if (end >= period.from || start) point(final ? 'FINISH' : 'CURRENT', new Date(end))
  const items: { issue_id: string; segment: ReportSegment }[] = []
  const counts = { DONE: 0, REMAINING: 0, REMOVED: removed.size }
  for (const [issue_id, value] of members) {
    const segment = value.done ? 'DONE' : 'REMAINING'
    counts[segment]++
    items.push({ issue_id, segment })
  }
  for (const issue_id of removed) items.push({ issue_id, segment: 'REMOVED' })
  const series: ReportSeries = {
    id: timeline.id,
    name: timeline.name,
    unit: timeline.unit,
    plan,
    actual: final ? done / scale : null,
    totals: totals(),
    points,
    markers,
    counts,
  }
  return { series, items }
}
