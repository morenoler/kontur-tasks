import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SlaCalendar } from '../../packages/contracts/src/service-queues.js'
import { SlaCalendarClock, readSlaClock } from '../../packages/domain/src/sla-calendar.js'

const dates = {
  friday: '2026-03-06',
  monday: '2026-03-09',
}
const range = (start: string, end: string) => ({ start, end })
const shift = (weekday: number, start: string, end: string) => ({ weekday, ...range(start, end) })
const calendar: SlaCalendar = {
  code: 'WORK',
  name: 'Будние дни',
  time_zone: 'UTC',
  week: [1, 2, 3, 4, 5].map((day) => shift(day, '09:00', '17:00')),
  exceptions: [],
}
const clock = (patch: Partial<SlaCalendar> = {}) => new SlaCalendarClock({ ...calendar, ...patch })
const at = (day: string, time: string) => new Date(day + 'T' + time + 'Z')
const mon = (time: string) => at(dates.monday, time)
const fri = (time: string) => at(dates.friday, time)

test('S1-07 AC-S1-03: выходные, пауза, достижение цели, первая секунда нарушения и восстановление расхода', () => {
  const work = clock()
  const opened = { started_at: fri('16:30'), ended_at: null }
  const response = readSlaClock(work, 7200, [{ ...opened, ended_at: fri('16:45') }], mon('12:00'))
  assert.equal(response.elapsed_seconds, 900)
  assert.equal(response.next_check_at, null)
  assert.equal(
    readSlaClock(work, 7200, [opened], fri('16:30')).due_at?.toISOString(),
    mon('10:30').toISOString(),
  )
  const paused = { ...opened, ended_at: mon('09:30') }
  assert.deepEqual(readSlaClock(work, 7200, [paused], mon('10:00')), {
    elapsed_seconds: 3600,
    due_at: null,
    breached_at: null,
    next_check_at: null,
  })
  const active = { started_at: mon('10:30'), ended_at: null }
  const exact = readSlaClock(work, 7200, [paused, active], mon('11:30'))
  assert.deepEqual(exact, {
    elapsed_seconds: 7200,
    due_at: mon('11:30'),
    breached_at: null,
    next_check_at: mon('11:30:01'),
  })
  const completed = readSlaClock(work, 7200, [paused, { ...active, ended_at: mon('11:31') }], mon('16:00'))
  assert.deepEqual(completed, {
    elapsed_seconds: 7260,
    due_at: mon('11:30'),
    breached_at: mon('11:30:01'),
    next_check_at: null,
  })
  const resumed = readSlaClock(
    work,
    7200,
    [paused, { ...active, ended_at: mon('11:31') }, { started_at: mon('13:00'), ended_at: null }],
    mon('13:01'),
  )
  assert.deepEqual(resumed, { ...completed, elapsed_seconds: 7320 })
})

test('S1-07: границы рабочих окон, обед, точное завершение в конце дня и суммирование долей секунд', () => {
  const work = clock({
    week: [shift(1, '13:00', '17:00'), shift(1, '09:00', '12:00'), shift(5, '16:00', '17:00')],
  })
  const start = fri('16:00')
  const active = { started_at: start, ended_at: null }
  assert.deepEqual(readSlaClock(work, 3600, [active], mon('08:59')), {
    elapsed_seconds: 3600,
    due_at: fri('17:00'),
    breached_at: null,
    next_check_at: mon('09:00:01'),
  })
  assert.equal(work.elapsedMs(mon('12:00'), mon('13:00')), 0)
  assert.equal(work.elapsedMs(mon('09:00'), mon('09:00')), 0)
  assert.equal(work.elapsedMs(mon('17:00'), mon('15:00')), 0)
  assert.deepEqual(work.deadline(start, 5 * 3600_000), mon('14:00'))
  assert.deepEqual(work.deadline(start, 0), start)
  assert.throws(() => work.deadline(start, -1))
  assert.throws(() => work.deadline(start, 0.5))
  const partial = readSlaClock(
    work,
    1,
    [
      { started_at: mon('11:59:59.500'), ended_at: mon('12:30') },
      { started_at: mon('13:00:00.500'), ended_at: null },
    ],
    mon('13:00:01.000'),
  )
  assert.equal(partial.elapsed_seconds, 1)
  assert.deepEqual(partial.due_at, mon('13:00:01'))
  assert.deepEqual(partial.next_check_at, mon('13:00:02'))
})

test('S1-07: ночная смена, замена исключением всего дня и перенос ночного исключения', () => {
  const week = [shift(7, '22:00', '02:00'), shift(5, '20:00', '00:00')]
  const sunday = at('2026-03-08', '21:00')
  const normal = clock({ week })
  assert.equal(normal.elapsedMs(sunday, mon('03:00')), 4 * 3600_000)
  const holiday = clock({ week, exceptions: [{ date: dates.monday, ranges: [] }] })
  assert.equal(holiday.elapsedMs(sunday, mon('03:00')), 2 * 3600_000)
  const special = clock({ week, exceptions: [{ date: '2026-03-08', ranges: [range('23:30', '03:30')] }] })
  assert.equal(special.elapsedMs(sunday, mon('04:00')), 4 * 3600_000)
  const closed = clock({
    week,
    exceptions: [
      { date: '2026-03-08', ranges: [range('23:30', '03:30')] },
      { date: dates.monday, ranges: [] },
    ],
  })
  assert.equal(closed.elapsedMs(sunday, mon('04:00')), 1800_000)
  const shorter = clock({ exceptions: [{ date: dates.monday, ranges: [range('10:30', '11:00')] }] })
  assert.equal(shorter.elapsedMs(mon('09:00'), mon('17:00')), 1800_000)
})

test('S1-07: переходы времени округляют пропущенные минуты к первой существующей и выбирают первое повторение', () => {
  const zone = 'America/New_York'
  const spring = (time: string) => at('2026-03-08', time)
  const autumn = (time: string) => at('2026-11-01', time)
  const short = clock({ time_zone: zone, week: [shift(7, '02:25', '03:30')] })
  assert.deepEqual(short.deadline(spring('06:00'), 1_000), spring('07:00:01'))
  assert.equal(short.elapsedMs(spring('05:00'), spring('10:00')), 1800_000)
  const skipped = clock({ time_zone: zone, week: [shift(7, '02:05', '02:45')] })
  assert.equal(skipped.elapsedMs(spring('05:00'), spring('10:00')), 0)
  const fold = clock({ time_zone: zone, week: [shift(7, '01:30', '02:00')] })
  assert.deepEqual(fold.deadline(autumn('04:00'), 1_000), autumn('05:30:01'))
  assert.equal(fold.elapsedMs(autumn('04:00'), autumn('09:00')), 5400_000)
})

test('S1-07: ускоренный расчёт длинного срока совпадает с календарным обходом при исключениях и изменениях зоны', () => {
  const continuous = [1, 2, 3, 4, 5, 6, 7].map((day) => shift(day, '00:00', '24:00'))
  const from = at('2025-02-01', '09:00')
  const to = at('2026-11-18', '13:32:19.129')
  for (const time_zone of ['UTC', 'America/New_York', 'Australia/Lord_Howe', 'America/Santiago']) {
    const work = clock({ time_zone, week: continuous, exceptions: [{ date: '2025-12-25', ranges: [] }] })
    const amount = to.getTime() - from.getTime() - 86400_000
    assert.equal(work.elapsedMs(from, to), amount)
    assert.deepEqual(work.deadline(from, amount), to)
  }
  const sparse = clock({ week: [shift(1, '12:00', '12:01')] })
  assert.deepEqual(sparse.deadline(mon('12:00'), 60_001), at('2026-03-16', '12:00:00.001'))
  assert.throws(() => sparse.deadline(mon('12:00'), Number.MAX_SAFE_INTEGER))
  assert.throws(() => sparse.deadline(at('9999-12-27', '15:00'), 60_000))
})

test('S1-07: пересечения, нулевая длительность, повторные исключения и неверные зоны отклоняются', () => {
  for (const patch of [
    { week: [] },
    { time_zone: '+05:00' },
    { time_zone: 'Mars/Foo' },
    { week: [shift(1, '08:00', '08:00')] },
    { week: [shift(7, '22:00', '02:00'), shift(1, '01:00', '03:00')] },
    {
      exceptions: [
        { date: dates.monday, ranges: [] },
        { date: dates.monday, ranges: [] },
      ],
    },
    { exceptions: [{ date: dates.monday, ranges: [range('08:00', '09:00'), range('08:30', '09:30')] }] },
  ])
    assert.throws(() => clock(patch))
})
