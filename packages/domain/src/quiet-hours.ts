import { Temporal } from '@js-temporal/polyfill'

export type SilentPeriod = { start: string; end: string }

/** Start inclusive, end exclusive, both interpreted on the recipient's clock.
 * Prefer the current offset in a repeated hour. No elapsed-hour arithmetic. */
export function quietUntil(now: Date, timezone: string, period: SilentPeriod | null | undefined) {
  if (!period || period.start === period.end) return
  const local = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timezone)
  const time = local.toPlainTime().toString({ smallestUnit: 'minute' })
  const wraps = period.start > period.end
  if (wraps ? time >= period.end && time < period.start : time < period.start || time >= period.end) return
  const day = wraps && time >= period.start ? local.add({ days: 1 }) : local
  const t = Temporal.PlainTime.from(period.end)
  const target = day.with(
    { hour: t.hour, minute: t.minute, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 },
    { offset: 'prefer', disambiguation: 'compatible' },
  )
  return new Date(target.epochMilliseconds)
}
