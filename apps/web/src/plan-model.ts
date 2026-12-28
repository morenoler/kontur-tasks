import { Temporal } from '@js-temporal/polyfill'
import {
  allocationHeader,
  baseWeekSeconds,
  baseDaySeconds,
} from '../../../packages/contracts/src/plan-options.js'
import type {
  PlanIssue,
  Scenario,
  PlanAllocation,
  PlanView,
  PlanComparison,
} from '../../../packages/contracts/src/plans.js'
import { failure } from './identity.js'

export const changeKinds = ['scopeAll', 'scopeAdded', 'scopeRemoved', 'scopeEdited'] as const
export type ChangeKind = (typeof changeKinds)[number]
type Change = PlanComparison['changes'][number]
export function changeKind(row: Change) {
  if (!row.before?.included && row.after?.included) return 'scopeAdded'
  if (row.before?.included && !row.after?.included) return 'scopeRemoved'
  return 'scopeEdited'
}
export function scopeChanges(changes: Change[], filter: ChangeKind, search: string) {
  const query = search.trim().toLowerCase()
  const count = { scopeAll: 0, scopeAdded: 0, scopeRemoved: 0, scopeEdited: 0 }
  const rows = changes.filter((row) => {
    if (query && !row.key.toLowerCase().includes(query) && !row.summary.toLowerCase().includes(query))
      return false
    const kind = changeKind(row)
    count.scopeAll++
    count[kind]++
    return filter === 'scopeAll' || filter === kind
  })
  return { count, rows }
}

export function planScale(start: string, end: string) {
  const first = Temporal.PlainDate.from(start)
  const days = Math.max(1, first.until(Temporal.PlainDate.from(end)).days + 1)
  const count = Math.min(8, days)
  const marks = Array.from({ length: count }, (_, i) =>
    first.add({ days: Math.floor((i * days) / count) }).toString(),
  )
  return { first, days, marks }
}
export function planSpan(scale: ReturnType<typeof planScale>, start: string | null, end: string | null) {
  if (!start || !end || start > end) return null
  const left = Math.max(0, scale.first.until(Temporal.PlainDate.from(start)).days)
  const right = Math.min(scale.days, scale.first.until(Temporal.PlainDate.from(end)).days + 1)
  return !(left < right)
    ? null
    : { offset: (100 * left) / scale.days, width: (100 * (right - left)) / scale.days }
}
export type Column = PlanView['columns'][number]
export function columnOrder(columns: Column[], teams: boolean) {
  return columns.filter((c) => teams || c !== 'TEAM')
}
export function moveItem<T>(source: T[], index: number, direction: -1 | 1) {
  const dest = index + direction
  if (index < 0 || index >= source.length || dest < 0 || dest >= source.length) return source
  const next = source.slice()
  next.splice(dest, 0, next.splice(index, 1)[0]!)
  return next
}
export type Parent = { id: string; title: string; key?: string; level: number }
export function hierarchyFor(
  scenario: Pick<Scenario, 'ancestors' | 'initiatives'> & { issues: Scenario['ancestors'] },
) {
  const byId = new Map([...scenario.ancestors, ...scenario.issues].map((row) => [row.issue_id, row]))
  const initiatives = new Map(scenario.initiatives.map((row) => [row.id, row]))
  return (id: string) => {
    let item = byId.get(id)
    const visited = new Set<string>([id])
    const path: Parent[] = []
    while (item) {
      const initiative = item.initiative_id && initiatives.get(item.initiative_id)
      if (initiative) {
        path.unshift({ id: initiative.id, title: initiative.name, level: 2 })
        break
      }
      if (!item.parent_id || visited.has(item.parent_id)) break
      visited.add(item.parent_id)
      item = byId.get(item.parent_id)
      if (item)
        path.unshift({
          id: item.issue_id,
          key: item.key,
          title: item.key + ' · ' + item.summary,
          level: item.level,
        })
    }
    return path
  }
}
export function dependencyCycle<T>(reason: unknown, visible: Map<string, T>): T[] {
  const errors = (failure(reason).errors ?? [])
    .filter((e) => e.field === 'cycle' && e.code === 'DEPENDENCY_CYCLE')
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  if (errors.some((entry) => !entry.message || !visible.has(entry.message))) return []
  return errors.map((entry) => visible.get(entry.message!)!)
}
export function selectChanges(rows: PlanIssue[], selection: string[]) {
  const ids = new Set(selection)
  return rows
    .filter((item) => item.can_apply && !item.stale && ids.has(item.issue_id))
    .map((item) => item.issue_id)
}

export function publicationProblems<T>(reason: unknown, visible: Map<string, T>) {
  const problems: { code: 'INCOMPLETE' | 'DEPENDENCY_VIOLATION' | 'RECALCULATE'; item: T; previous?: T }[] =
    []
  const response = failure(reason)
  if (response.status !== 409 && response.status !== 412) return problems
  for (const { field, code, message } of response.errors ?? []) {
    if (!field?.startsWith('issues.')) continue
    const item = visible.get(field.slice(7))
    if (!item) continue
    if (code === 'RECALCULATE') problems.push({ code, item })
    if (code === 'INCOMPLETE' || code === 'DEPENDENCY_VIOLATION') {
      const previous = message && visible.get(message)
      problems.push({ code, item, ...(previous ? { previous } : {}) })
    }
  }
  return problems
}
export function sprintDays(sprint: { starts_at: string; ends_at: string }, timezone: string) {
  const day = (at: string) => Temporal.Instant.from(at).toZonedDateTimeISO(timezone).toPlainDate().toString()
  return { period_start: day(sprint.starts_at), period_end: day(sprint.ends_at) }
}
export function weekOf(date: string) {
  const day = Temporal.PlainDate.from(date)
  const monday = day.subtract({ days: day.dayOfWeek - 1 })
  return { period_start: monday.toString(), period_end: monday.add({ days: 6 }).toString() }
}
export function capacityRatio(value: number | null, locale: string) {
  return value === null
    ? '—'
    : (value * 100).toLocaleString(locale, { maximumFractionDigits: value > 1 && value < 1.00005 ? 4 : 2 }) +
        '%'
}
export type Measure = 'percent' | 'days' | 'seconds'
export function duration(unit: Measure, amount: string) {
  const input = amount.trim().replace(',', '.')
  if (!/^\d+(?:\.\d{1,2})?$/.test(input)) return null
  const seconds =
    Number(input) * (unit === 'percent' ? baseWeekSeconds / 100 : unit === 'days' ? baseDaySeconds : 1)
  return seconds <= 2147483647 && Math.abs(Math.round(seconds) - seconds) < 1e-6 ? Math.round(seconds) : null
}
export function allocationCsv(allocations: PlanAllocation[]) {
  return [
    allocationHeader,
    ...allocations.map((a) => [a.user_id, a.week_start, a.issue_id, a.kind, a.seconds, '', ''].join(',')),
  ].join('\n')
}
