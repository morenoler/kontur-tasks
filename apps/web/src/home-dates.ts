import { addDays, dayNumber, firstFocus, lastFocus, monthStart, scheduleDay } from './view-dates.js'

export function duePeriod(value: string | null) {
  return value === 'overdue' || value === 'today' ? value : scheduleDay(value) ?? 'all'
}

export function matchesDue(date: string | null | undefined, period: string, today: string) {
  if (period === 'all') return true
  if (!date) return false
  if (period === 'overdue') return date < today
  return date === (period === 'today' ? today : period)
}

export function moveMonth(day: string, direction: -1 | 1) {
  const first = monthStart(day, direction)
  if (first < firstFocus) return firstFocus
  if (first > lastFocus) return lastFocus
  const days = dayNumber(monthStart(first, 1)) - dayNumber(first)
  return addDays(first, Math.min(Number(day.slice(-2)), days) - 1)
}

export function calendarStep(day: string, key: string) {
  if (key === 'PageUp' || key === 'PageDown') return moveMonth(day, key === 'PageUp' ? -1 : 1)
  const weekday = (new Date(day).getUTCDay() + 6) % 7
  const step = new Map([
    ['ArrowLeft', -1], ['ArrowRight', 1], ['ArrowUp', -7], ['ArrowDown', 7],
    ['Home', -weekday], ['End', 6 - weekday],
  ]).get(key)
  if (step === undefined) return null
  const next = addDays(day, step)
  return next < firstFocus ? firstFocus : next > lastFocus ? lastFocus : next
}
