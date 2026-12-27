import { Temporal } from '@js-temporal/polyfill'

function instant(input: string): Temporal.Instant {
  // Offsets are mandatory on the wire. Temporal also accepts offset-free calendar formats elsewhere.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/i.test(input)) {
    throw new RangeError('Expected an RFC 3339 timestamp with an offset')
  }
  return Temporal.Instant.from(input)
}

function calendarDate(input: string): Temporal.PlainDate {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) throw new RangeError('Expected YYYY-MM-DD')
  return Temporal.PlainDate.from(input)
}

function namedZone(zone: string) {
  // Temporal resolves IANA names and rejects unknown ones. Fixed offsets lose DST transition rules.
  if (!/^[a-z][a-z0-9._+/-]*$/i.test(zone)) throw new RangeError('Expected an IANA time zone')
  return zone
}

export function eventInstant(value: string): string {
  return instant(value).toString()
}

export function workDate(value: string): string {
  return calendarDate(value).toString()
}

/** Supply the user's zone for search and the SLA calendar's zone for service intervals. */
export function dateAt(value: string, zone: string): string {
  return instant(value).toZonedDateTimeISO(namedZone(zone)).toPlainDate().toString()
}

/** Convert the inclusive range of local dates to a half-open interval of instants. */
export function dateRange(first: string, last: string, zone: string) {
  const start = calendarDate(first)
  const end = calendarDate(last)
  if (Temporal.PlainDate.compare(start, end) > 0) throw new RangeError('Reversed date range')
  const timeZone = namedZone(zone)
  return {
    start: start.toZonedDateTime(timeZone).toInstant().toString(),
    end: end.add({ days: 1 }).toZonedDateTime(timeZone).toInstant().toString(),
  }
}

export function inInterval(value: string, start: string, end: string | null): boolean {
  const event = instant(value)
  const from = instant(start)
  const until = end === null ? null : instant(end)
  if (until && Temporal.Instant.compare(from, until) > 0) throw new RangeError('Reversed interval')
  return Temporal.Instant.compare(event, from) >= 0 && (!until || Temporal.Instant.compare(event, until) < 0)
}

/** A local schedule has one occurrence per date and minute, even across a repeated hour. */
export function scheduledInstant(date: string, minute: string, zone: string): string {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(minute)) throw new RangeError('Expected HH:mm')
  const requested = calendarDate(date).toPlainDateTime(minute)
  const earlier = requested.toZonedDateTime(namedZone(zone), { disambiguation: 'earlier' })
  if (earlier.toPlainDateTime().equals(requested)) return earlier.toInstant().toString()

  // In a gap, moving forward by the offset shift would preserve e.g. :25 instead of choosing :00.
  const transition = earlier.getTimeZoneTransition('next')
  if (!transition) throw new RangeError('Cannot resolve missing local minute')
  return transition.round({ smallestUnit: 'minute', roundingMode: 'ceil' }).toInstant().toString()
}

export function workSeconds(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Expected non-negative integer seconds')
  return value
}

/** PostgreSQL numeric(12,2) in text form, with no intermediate IEEE-754 rounding. */
export function points(value: string): string {
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(value)) throw new RangeError('Expected non-negative numeric(12,2)')
  const [whole, fraction = ''] = value.split('.')
  return `${BigInt(whole!)}.${fraction.padEnd(2, '0')}`
}

export function compareDecimal(left: string, right: string): -1 | 0 | 1 {
  const decimal = /^-?\d+(?:\.\d+)?$/
  if (!decimal.test(left) || !decimal.test(right)) throw new RangeError('Expected decimal values')
  const [a, af = ''] = left.split('.')
  const [b, bf = ''] = right.split('.')
  const scale = Math.max(af.length, bf.length)
  const x = BigInt(a! + af.padEnd(scale, '0'))
  const y = BigInt(b! + bf.padEnd(scale, '0'))
  return x === y ? 0 : x < y ? -1 : 1
}

const currencies = new Set(Intl.supportedValuesOf('currency'))

export function money(minorUnits: number, currency: string) {
  if (!Number.isSafeInteger(minorUnits) || !currencies.has(currency)) {
    throw new RangeError('Expected integer minor units and an ISO 4217 currency code')
  }
  return { minorUnits, currency }
}
