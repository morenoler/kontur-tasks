import type { ViewIssue } from '../../../packages/contracts/src/views.js'
export type Interval = Pick<ViewIssue, 'start_date' | 'due_date'>
export type DateCommand = 'shift' | 'start' | 'end' | 'schedule'
const dayMs = 86400000
const asDate = (day: string) => new Date(day + 'T00:00:00.000Z')
const iso = (d: Date) => d.toISOString().slice(0, 10)
export function dayNumber(day: string) {
  return asDate(day).valueOf() / dayMs
}
export function addDays(day: string, days: number) {
  const value = asDate(day)
  value.setUTCDate(value.getUTCDate() + days)
  return iso(value)
}
export function monthStart(day: string, offset = 0) {
  const value = asDate(day)
  value.setUTCMonth(value.getUTCMonth() + offset, 1)
  return iso(value)
}
// Leave space for the days from adjacent months on both edges of the grid.
export const firstFocus = '0002-01-01'
export const lastFocus = '9998-12-31'
export function scheduleDay(value: string | null) {
  if (!value || value < firstFocus || value > lastFocus || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const parsed = asDate(value)
  return Number.isFinite(parsed.valueOf()) && iso(parsed) === value ? value : null
}
export function moveFocus(day: string, calendar: boolean, offset: -1 | 1) {
  const next = calendar ? monthStart(day, offset) : addDays(day, offset * 21)
  if (next < firstFocus) return firstFocus
  if (next > lastFocus) return calendar ? monthStart(lastFocus) : lastFocus
  return next
}
export function monthDays(day: string) {
  const first = monthStart(day)
  const from = addDays(first, -((asDate(first).getUTCDay() + 6) % 7))
  const count = Math.ceil((dayNumber(monthStart(first, 1)) - dayNumber(from)) / 7) * 7
  return Array.from({ length: count }, (_, i) => addDays(from, i))
}
export function dayLabel(day: string, locale: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(asDate(day))
}
export function localDay(timezone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  return ['year', 'month', 'day'].map((key) => parts.find((p) => p.type === key)!.value).join('-')
}
export function interval(issue: Interval) {
  const first = issue.start_date ?? issue.due_date
  const last = issue.due_date ?? issue.start_date
  return first && last ? { first, last } : null
}
export function adjust(issue: Interval, command: DateCommand, origin: string, day: string): Interval {
  const { start_date, due_date } = issue
  if (command === 'schedule') return { start_date, due_date: day }
  const first = start_date ?? due_date,
    last = due_date ?? start_date
  if (command === 'start') return { start_date: last && day > last ? last : day, due_date: last }
  if (command === 'end') return { start_date: first, due_date: first && day < first ? first : day }
  const delta = dayNumber(day) - dayNumber(origin)
  return {
    start_date: start_date && addDays(start_date, delta),
    due_date: due_date && addDays(due_date, delta),
  }
}
export function bounds(first: string, last: string, from: string, size: number) {
  const offset = dayNumber(from)
  const start = Math.max(0, dayNumber(first) - offset)
  const end = Math.min(size - 1, dayNumber(last) - offset)
  return start > end ? null : { start, end, span: end - start + 1 }
}
export function lanes<T extends { first: string; last: string }>(entries: T[], from: string, count: number) {
  const occupied: number[] = []
  return entries
    .flatMap((item) => {
      const range = bounds(item.first, item.last, from, count)
      return range ? [{ item, ...range }] : []
    })
    .sort((a, b) => a.start - b.start)
    .map((range) => {
      const free = occupied.findIndex((end) => end < range.start)
      const row = free < 0 ? occupied.length : free
      occupied[row] = range.end
      return { row, ...range }
    })
}
