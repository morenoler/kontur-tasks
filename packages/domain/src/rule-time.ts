import { Temporal } from '@js-temporal/polyfill'
import type { RecurrenceInput, RuleTrigger } from '../../contracts/src/rules.js'
import { dateAt, scheduledInstant } from './time.js'

type Scheduled = Extract<RuleTrigger, { event: 'schedule' }>
export function scheduleAt(input: Scheduled, now: Date, future: boolean) {
  const first = Temporal.PlainDate.from(dateAt(now.toISOString(), input.time_zone))
  for (let offset = 0; offset <= 7; offset++) {
    const date = first.add({ days: future ? offset : -offset })
    if (!input.days.includes(date.dayOfWeek)) continue
    const instant = new Date(scheduledInstant(date.toString(), input.time, input.time_zone))
    if (future ? instant > now : instant <= now) return instant
  }
  throw new RangeError('Invalid weekly schedule')
}

export function shiftDate(value: string | null, from: string, to: string) {
  if (!value) return null
  const delta = Temporal.PlainDate.from(from).until(to).days
  return Temporal.PlainDate.from(value).add({ days: delta }).toString()
}

// Each occurrence is derived from the original anchor. Advancing a clipped
// February date by one month would drift from January 31 to March 28.
export function nextRecurrence(input: RecurrenceInput, now: Date, completion?: Date) {
  if (input.paused || (input.mode === 'COMPLETION' && !completion)) return null
  const base = Temporal.PlainDate.from(
    completion ? dateAt(completion.toISOString(), input.time_zone) : input.anchor_date,
  )
  const month = input.frequency === 'MONTH'
  const step = input.interval * (input.frequency === 'WEEK' ? 7 : 1)
  const today = Temporal.PlainDate.from(dateAt(now.toISOString(), input.time_zone))
  const diff = month ? (today.year - base.year) * 12 + today.month - base.month : base.until(today).days
  const offset = completion ? 1 : Math.max(0, Math.floor(diff / step))
  for (const index of [offset, offset + 1]) {
    const count = index * step
    const day = base.add(month ? { months: count } : { days: count }).toString()
    if (day.length !== 10 || (input.end_date && day > input.end_date)) return null
    const candidate = new Date(scheduledInstant(day, input.time, input.time_zone))
    if (completion || candidate > now) return candidate
  }
  return null
}
