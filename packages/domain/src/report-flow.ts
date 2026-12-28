import type { ControlResult, FlowResult, QueueResult } from '../../contracts/src/analytics.js'
import type { Period } from './report-series.js'
import { dateAt } from './time.js'

/** Only changed fields are present. A missing property keeps its old value.
 * The order is (occurred_at, issue_id, issue_version), including simultaneous edits. */
export interface Observation {
  issue_id: string
  at: Date
  status_id?: string
  done?: boolean
  estimate?: number | null
  member?: boolean
  assignee_id?: string | null
  remaining_seconds?: number | null
}
export interface Column {
  id: string
  name: string
  statuses: string[]
}
function distribution(values: number[]) {
  const n = values.length
  if (!n) return { count: 0, mean_seconds: null, median_seconds: null, p95_seconds: null }
  const a = [...values].sort((a, b) => a - b)
  const median = (a[Math.floor((n - 1) / 2)]! + a[Math.floor(n / 2)]!) / 2
  return {
    count: n,
    mean_seconds: a.reduce((a, b) => a + b, 0) / n,
    median_seconds: median,
    p95_seconds: a[Math.ceil(n * 0.95) - 1]!,
  }
}
export function localDays(p: Period) {
  if (p.endExclusive <= p.from) return []
  const day = dateAt(new Date(p.endExclusive - 1).toISOString(), p.timezone)
  return [...p.days, { day, end: p.endExclusive }]
}

export function controlChart(changes: Observation[], p: Period, statuses: Set<string>): ControlResult {
  const visits = new Map<string, { start: number | null; elapsed: number; exit: number | null }>()
  for (const { issue_id, at, status_id } of changes) {
    if (!status_id || at.getTime() >= p.endExclusive) continue
    const visit = visits.get(issue_id) ?? { start: null, elapsed: 0, exit: null }
    const inside = statuses.has(status_id)
    if (inside && visit.start === null) visit.start = at.getTime()
    if (!inside && visit.start !== null) {
      visit.elapsed += at.getTime() - visit.start
      visit.exit = at.getTime()
      visit.start = null
    }
    visits.set(issue_id, visit)
  }
  const items: ControlResult['items'] = []
  for (const [issue_id, visit] of visits) {
    if (visit.start !== null || visit.exit === null || visit.exit < p.from) continue
    items.push({ issue_id, exit_at: new Date(visit.exit).toISOString(), seconds: visit.elapsed / 1000 })
  }
  items.sort((a, b) => a.exit_at.localeCompare(b.exit_at) || a.issue_id.localeCompare(b.issue_id))
  return { ...distribution(items.map((i) => i.seconds)), items }
}

export function cumulativeFlow(changes: Observation[], p: Period, columns: Column[]): FlowResult {
  const map = new Map<string, number>()
  columns.forEach((column, index) => column.statuses.forEach((s) => map.set(s, index)))
  const counts = Array<number>(columns.length + 1).fill(0)
  const current = new Map<string, number>()
  let pos = 0
  const days = localDays(p).map(({ day, end }) => {
    while (pos < changes.length && changes[pos]!.at.getTime() < end) {
      const { issue_id, status_id } = changes[pos++]!
      if (!status_id) continue
      const old = current.get(issue_id)
      if (old !== undefined) counts[old] = counts[old]! - 1
      const next = map.get(status_id) ?? columns.length
      counts[next] = counts[next]! + 1
      current.set(issue_id, next)
    }
    return { date: day, counts: [...counts] }
  })
  return {
    columns: [...columns.map(({ id, name }) => ({ id, name })), { id: null, name: 'Без колонки' }],
    days,
  }
}

type Log = { author_id: string; seconds: number }
export function queueReport(
  changes: Observation[],
  p: Period,
  logs: Log[],
  names: Map<string, string>,
): QueueResult {
  const issues = new Map<
    string,
    { created: number; lastDone: number | null; assignee: string | null; remaining: number }
  >()
  const groups = new Map<string | null, QueueResult['workload'][number]>()
  const byUser = (user_id: string | null) => {
    const row = groups.get(user_id) ?? {
      user_id,
      name: user_id === null ? null : (names.get(user_id) ?? null),
      count: 0,
      remaining_seconds: 0,
      logged_seconds: 0,
    }
    groups.set(user_id, row)
    return row
  }
  for (const log of logs) byUser(log.author_id).logged_seconds += log.seconds
  let pos = 0
  function advance(end: number) {
    let created = 0
    const completed = new Set<string>()
    while (pos < changes.length && changes[pos]!.at.getTime() < end) {
      const e = changes[pos++]!
      const old = issues.get(e.issue_id)
      if (!old) created++
      const state = old ?? { created: e.at.getTime(), lastDone: null, assignee: null, remaining: 0 }
      if (e.done === true && state.lastDone === null) {
        completed.add(e.issue_id)
        state.lastDone = e.at.getTime()
      }
      if (e.done === false) state.lastDone = null
      if (e.assignee_id !== undefined) state.assignee = e.assignee_id
      if (e.remaining_seconds !== undefined) state.remaining = e.remaining_seconds ?? 0
      issues.set(e.issue_id, state)
    }
    return { created, completed: completed.size }
  }
  advance(Math.min(p.from, p.endExclusive))
  const days = localDays(p).map(({ day, end }) => ({ date: day, ...advance(end) }))
  const items: QueueResult['items'] = []
  const open: number[] = [],
    resolved: number[] = []
  if (days.length)
    for (const [issue_id, row] of issues) {
      if (row.lastDone === null) {
        const seconds = (p.endExclusive - 1 - row.created) / 1000
        open.push(seconds)
        items.push({ issue_id, state: 'OPEN', seconds })
        const group = byUser(row.assignee)
        group.count++
        group.remaining_seconds += row.remaining
      } else if (row.lastDone >= p.from) {
        const seconds = (row.lastDone - row.created) / 1000
        resolved.push(seconds)
        items.push({ issue_id, state: 'RESOLVED', seconds })
      }
    }
  const workload = [...groups.values()].sort(
    (a, b) => b.count - a.count || (a.user_id ?? '').localeCompare(b.user_id ?? ''),
  )
  return { days, open: distribution(open), resolved: distribution(resolved), workload, items }
}
