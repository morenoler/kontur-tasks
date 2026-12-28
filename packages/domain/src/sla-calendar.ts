import { Temporal } from '@js-temporal/polyfill'
import type { SlaCalendar, SlaRange } from '../../contracts/src/service-queues.js'
import { invalid } from './errors.js'
import { dateAt, scheduledInstant } from './time.js'

const days = 7
const minute = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5))
type Window = readonly [number, number]
type Day = Temporal.PlainDate
export type SlaInterval = { started_at: Date; ended_at: Date | null }

function add(ranges: SlaRange[], start: string, end: string) {
  if (start >= end || ranges.some((range) => start < range.end && range.start < end))
    invalid('calendar', 'OVERLAPPING_WINDOWS')
  ranges.push({ start, end })
  ranges.sort((a, b) => a.start.localeCompare(b.start))
}

function split(first: SlaRange[], next: () => SlaRange[], { start, end }: SlaRange) {
  if (start <= end) add(first, start, end)
  else {
    add(first, start, '24:00')
    if (end !== '00:00') add(next(), '00:00', end)
  }
}

// Один объект используется для всех циклов одной редакции календаря в данном запросе.
// Локальное расписание не зависит от часового пояса компьютера или пользователя.
export class SlaCalendarClock {
  private readonly week = Array.from({ length: days }, (): SlaRange[] => [])
  private readonly exceptions = new Map<string, SlaRange[]>()
  private readonly dates: string[]
  private readonly weekMs: number
  private readonly windows = new Map<string, Window[]>()
  private readonly zone: string

  constructor(calendar: SlaCalendar) {
    this.zone = calendar.time_zone
    try {
      dateAt('2026-01-01T00:00:00Z', this.zone)
    } catch {
      invalid('time_zone', 'INVALID_ZONE')
    }
    for (const shift of calendar.week)
      split(this.week[shift.weekday - 1]!, () => this.week[shift.weekday % days]!, shift)
    this.weekMs = this.week
      .flat()
      .reduce((sum, range) => sum + 60000 * (minute(range.end) - minute(range.start)), 0)
    if (!this.weekMs) invalid('week', 'EMPTY_CALENDAR')
    // Исключение заменяет весь локальный день, включая остаток ночной смены накануне.
    for (const { date } of calendar.exceptions) {
      if (this.exceptions.has(date)) invalid('exceptions', 'DUPLICATE_DATE')
      this.exceptions.set(date, [])
    }
    const closed = new Set(calendar.exceptions.filter((e) => !e.ranges.length).map((e) => e.date))
    for (const { date, ranges } of calendar.exceptions) {
      for (const range of ranges)
        split(
          this.exceptions.get(date)!,
          () => {
            const tomorrow = Temporal.PlainDate.from(date).add({ days: 1 }).toString()
            if (closed.has(tomorrow)) return []
            if (!this.exceptions.has(tomorrow)) this.exceptions.set(tomorrow, [])
            return this.exceptions.get(tomorrow)!
          },
          range,
        )
    }
    this.dates = [...this.exceptions.keys()].sort()
  }

  validateTarget(seconds: number) {
    // Крайний срок должен помещаться в четырёхзначный год RFC 3339.
    const years = 9998 - new Date().getUTCFullYear()
    if (seconds * 1000 > this.weekMs * 52 * years) invalid('target_seconds', 'OUT_OF_RANGE')
  }

  private dayWindows(day: Day): Window[] {
    const key = day.toString(),
      cached = this.windows.get(key)
    if (cached) return cached
    const instant = (value: string) =>
      value === '24:00'
        ? day.add({ days: 1 }).toZonedDateTime(this.zone).epochMilliseconds
        : Date.parse(scheduledInstant(key, value, this.zone))
    const result: Window[] = []
    for (const range of this.exceptions.get(key) ?? this.week[day.dayOfWeek - 1]!) {
      const start = instant(range.start),
        end = instant(range.end)
      // Пропущенный час может превратить локальную смену в пустой интервал.
      if (start < end) result.push([start, end])
    }
    this.windows.set(key, result)
    return result
  }

  // Длинные отрезки с постоянным смещением без исключений можно считать неделями.
  // Неделя, в которой достигается цель, всегда разбирается до конкретной секунды.
  private completeWeeks(day: Day, last: Day | undefined, remaining: number) {
    const local = day.toZonedDateTime(this.zone)
    if (local.hour || local.minute || !local.toPlainDate().equals(day)) return 0
    const transition = local.getTimeZoneTransition('next')?.toPlainDate()
    const exception = this.dates.find((value) => value >= day.toString())
    const span = (end: Day | string | undefined) => (end ? day.until(end).days : Infinity)
    const available = Math.min(span(transition), span(exception), span(last))
    return Math.min(Math.floor(available / days), Math.floor((remaining - 1) / this.weekMs))
  }

  private walk(start: Date, end: Date | undefined, target: number) {
    let day = Temporal.PlainDate.from(dateAt(start.toISOString(), this.zone)),
      elapsed = 0,
      first = true
    const last = end ? Temporal.PlainDate.from(dateAt(end.toISOString(), this.zone)) : undefined
    const high = end?.getTime() ?? Infinity
    while (!last || Temporal.PlainDate.compare(day, last) <= 0) {
      if (day.year > 9999) invalid('target_seconds', 'OUT_OF_RANGE')
      if (!first && target - elapsed > this.weekMs && (!last || day.until(last).days >= days)) {
        const weeks = this.completeWeeks(day, last, target - elapsed)
        if (weeks > 0) {
          if (weeks > 53 * (10000 - day.year)) invalid('target_seconds', 'OUT_OF_RANGE')
          elapsed += this.weekMs * weeks
          day = day.add({ weeks })
          continue
        }
      }
      first = false
      for (const [a, b] of this.dayWindows(day)) {
        const from = Math.max(start.getTime(), a)
        const duration = Math.max(0, Math.min(high, b) - from)
        if (elapsed + duration >= target) return from + (target - elapsed)
        elapsed += duration
      }
      day = day.add({ days: 1 })
    }
    return elapsed
  }

  elapsedMs(start: Date, end: Date) {
    if (end <= start) return 0
    return this.walk(start, end, Infinity)
  }

  deadline(start: Date, remainingMs: number) {
    if (!Number.isSafeInteger(remainingMs) || remainingMs < 0) invalid('target_seconds')
    return remainingMs === 0 ? start : new Date(this.walk(start, undefined, remainingMs))
  }
}

export function readSlaClock(
  clock: SlaCalendarClock,
  targetSeconds: number,
  intervals: SlaInterval[],
  now: Date,
) {
  const target = targetSeconds * 1000
  let elapsed = 0,
    due: Date | null = null,
    breach: Date | null = null,
    next: Date | null = null
  for (const { started_at: start, ended_at: end } of intervals) {
    const before = elapsed
    elapsed += clock.elapsedMs(start, end ?? now)
    if (!due && (elapsed >= target || !end)) due = clock.deadline(start, target - before)
    // Учитываются целые рабочие секунды. Конец смены может отделять
    // достижение цели от первой секунды превышения на несколько дней.
    if (!breach && elapsed >= target + 1000) breach = clock.deadline(start, target + 1000 - before)
    else if (!end && !breach) next = clock.deadline(start, target + 1000 - before)
  }
  return {
    elapsed_seconds: Math.floor(elapsed / 1000),
    due_at: due,
    breached_at: breach,
    next_check_at: next,
  }
}
