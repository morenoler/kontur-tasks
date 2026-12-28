import type {
  ServiceQueue,
  QueueInput,
  SlaCalendar,
  SlaEvent,
  SlaPolicy,
  SlaRange,
} from '../../../packages/contracts/src/service-queues.js'
import { slaEvents, slaMetrics } from '../../../packages/contracts/src/service-queue-options.js'
import { knownTimezone } from './organization.js'

type Filter = NonNullable<QueueInput['sla']>
function childrenOf(queues: ServiceQueue[]) {
  const byParent = new Map<string, ServiceQueue[]>()
  for (const queue of queues) {
    if (!queue.parent_id) continue
    const children = byParent.get(queue.parent_id) ?? []
    children.push(queue)
    byParent.set(queue.parent_id, children)
  }
  return byParent
}
export function queueTree(queues: ServiceQueue[]) {
  const ordered = queues
    .slice()
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  const children = childrenOf(ordered)
  const ids = new Set(ordered.map((row) => row.id))
  const roots = ordered.filter((row) => !row.parent_id || !ids.has(row.parent_id))
  const seen = new Set<string>()
  const rows: { queue: ServiceQueue; level: number }[] = []
  for (const root of [...roots, ...ordered]) {
    const stack = [{ queue: root, level: 0 }]
    while (stack.length) {
      const entry = stack.pop()!
      if (seen.has(entry.queue.id)) continue
      seen.add(entry.queue.id)
      rows.push(entry)
      const items = children.get(entry.queue.id) ?? []
      for (let i = items.length - 1; i >= 0; i--) stack.push({ queue: items[i]!, level: entry.level + 1 })
    }
  }
  return rows
}
export function queueDescendants(queues: ServiceQueue[], id: string) {
  const children = childrenOf(queues)
  const found = new Set([id])
  for (const parent of found) for (const child of children.get(parent) ?? []) found.add(child.id)
  return found
}
export function slaFilter(
  metric: Filter['metric'] | '',
  state: Filter['state'] | '',
  min: string,
  max: string,
): Filter | null | undefined {
  const filter: Filter = {}
  if (metric) filter.metric = metric
  if (state) filter.state = state
  for (const value of [min, max])
    if (value !== '' && (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value)))) return undefined
  if (min !== '') filter.remaining_min = Number(min)
  if (max !== '') filter.remaining_max = Number(max)
  if (min !== '' && max !== '' && Number(max) < Number(min)) return undefined
  return Object.keys(filter).length ? filter : null
}
export function formatBudget(raw: number, locale: string) {
  const value = Math.abs(raw)
  const hours = Math.floor(value / 3600),
    minutes = Math.floor((value % 3600) / 60),
    seconds = value % 60
  const parts = []
  if (hours) parts.push(hours + (locale === 'ru' ? ' ч' : ' h'))
  if (hours || minutes) parts.push(minutes + (locale === 'ru' ? ' мин' : ' min'))
  parts.push(seconds + (locale === 'ru' ? ' с' : ' s'))
  return (raw < 0 ? '−' : '') + parts.join(' ')
}
const minute = (value: string) =>
  /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? Number(value.slice(0, 2)) * 60 + Number(value.slice(-2)) : NaN
function checkRanges(ranges: { day: number; range: SlaRange }[], period: number) {
  const windows: { from: number; to: number }[] = []
  for (const { day, range } of ranges) {
    const start = minute(range.start)
    const end = range.end === '24:00' ? 1440 : minute(range.end)
    if (!Number.isFinite(start) || !Number.isFinite(end) || start === end) return 'interval'
    const midnight = day * 1440
    const to = midnight + (end < start ? end + 1440 : end)
    windows.push({ from: midnight + start, to: Math.min(to, period) })
    if (to > period) windows.push({ from: 0, to: to - period })
  }
  windows.sort((a, b) => a.from - b.from)
  for (let i = 1; i < windows.length; i++) if (windows[i - 1]!.to > windows[i]!.from) return 'overlap'
  return null
}
export function calendarIssue(input: SlaCalendar) {
  if (!/^[A-Z][A-Z0-9_]{0,31}$/.test(input.code)) return 'invalidCode'
  if (!input.name.trim()) return 'missingName'
  if (!knownTimezone(input.time_zone)) return 'zone'
  if (!input.week.length || input.week.length > 168) return 'week'
  const invalid = checkRanges(
    input.week.map((range) => ({ day: range.weekday - 1, range })),
    7 * 1440,
  )
  if (invalid) return invalid
  const seen = new Set<string>()
  for (const exception of input.exceptions) {
    if (!exception.date) return 'missingDate'
    if (seen.has(exception.date)) return 'duplicateDate'
    seen.add(exception.date)
    const issue = checkRanges(
      exception.ranges.map((range) => ({ day: 0, range })),
      2880,
    )
    if (issue) return issue
  }
  return null
}
export function eventKey(event: SlaEvent) {
  return typeof event === 'string' ? event : 'status.' + event.status_id
}
export function chosenEvent(key: string): SlaEvent {
  const named = slaEvents.find((item) => item === key)
  return named ?? { status_id: key.slice('status.'.length) }
}
export function policyIssue(policies: SlaPolicy[], calendars: SlaCalendar[]) {
  for (const metric of slaMetrics) {
    const rules = policies.filter((p) => p.metric === metric).sort((a, b) => a.priority - b.priority)
    const priorities = new Set<number>()
    for (const rule of rules) {
      if (
        !Number.isInteger(rule.priority) ||
        rule.priority < 1 ||
        rule.priority > 2147483647 ||
        priorities.has(rule.priority)
      )
        return 'priority'
      priorities.add(rule.priority)
      if (
        !Number.isInteger(rule.target_seconds) ||
        rule.target_seconds < 1 ||
        rule.target_seconds > 2147483647
      )
        return 'target'
      if (!calendars.some((c) => c.code === rule.calendar)) return 'missingCalendar'
      if (!rule.start.length || !rule.finish.length) return 'events'
    }
    if (
      !rules.length ||
      rules.some((rule, i) => (Object.keys(rule.when).length === 0) !== (i === rules.length - 1))
    )
      return 'fallback'
  }
  return null
}
export function nextPolicy(items: SlaPolicy[], metric: SlaPolicy['metric']): SlaPolicy {
  const own = items.filter((row) => row.metric === metric)
  const fallback = own.find((row) => !Object.keys(row.when).length)!
  const priority = Math.max(0, ...own.filter((row) => row !== fallback).map((row) => row.priority)) + 1
  return { ...fallback, priority }
}
export function insertPolicy(items: SlaPolicy[], item: SlaPolicy) {
  // Keep the unconditional rule last when a new rule is inserted at its priority.
  return [
    ...items.map((row) =>
      row.metric === item.metric && row.priority === item.priority && !Object.keys(row.when).length
        ? { ...row, priority: row.priority + 1 }
        : row,
    ),
    item,
  ]
}
