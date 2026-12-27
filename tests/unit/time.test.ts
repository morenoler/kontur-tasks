import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  compareDecimal,
  dateAt,
  dateRange,
  eventInstant,
  inInterval,
  money,
  points,
  scheduledInstant,
  workDate,
  workSeconds,
} from '../../packages/domain/src/time.js'

test('A2-05: RFC 3339 events retain precise instants, work dates retain calendar values', () => {
  assert.equal(eventInstant('2026-04-04T00:02:03.123456789+05:30'), '2026-04-03T18:32:03.123456789Z')
  assert.equal(eventInstant('2026-04-04T00:02:03-07:00'), '2026-04-04T07:02:03Z')
  for (const invalid of ['2026-04-04', '2026-04-04T00:00:00', '2026-02-29T00:00:00Z', '2026-04-01T04:20Z']) {
    assert.throws(() => eventInstant(invalid), RangeError)
  }
  assert.equal(workDate('2024-02-29'), '2024-02-29')
  for (const invalid of ['2026-04-04T00:02:03Z', '2026-04-31', '2026-4-1']) {
    assert.throws(() => workDate(invalid), RangeError)
  }
  const instant = '2026-05-01T01:00:00Z'
  assert.equal(dateAt(instant, 'America/Los_Angeles'), '2026-04-30')
  assert.equal(dateAt(instant, 'Asia/Tokyo'), '2026-05-01')
  assert.throws(() => dateAt(instant, '+01:00'), RangeError)
  assert.throws(() => dateAt(instant, 'Nonexistent/Place'), RangeError)
})

test('A2-05: calendar form boundaries are inclusive, instants and membership use [start,end)', () => {
  const { start, end } = dateRange('2024-03-10', '2024-03-10', 'America/New_York')
  assert.equal(start, '2024-03-10T05:00:00Z')
  assert.equal(end, '2024-03-11T04:00:00Z')
  assert.equal(inInterval(start, start, end), true)
  assert.equal(inInterval('2024-03-10T23:59:59.999999999-04:00', start, end), true)
  assert.equal(inInterval(end, start, end), false)
  assert.equal(inInterval(end, start, null), true)
  assert.equal(inInterval(start, end, null), false)
  assert.throws(() => inInterval(start, end, start), RangeError)
  assert.throws(() => dateRange('2024-03-11', '2024-03-10', 'UTC'), RangeError)
  assert.deepEqual(dateRange('2024-11-03', '2024-11-03', 'America/New_York'), {
    start: '2024-11-03T04:00:00Z',
    end: '2024-11-04T05:00:00Z',
  })
  assert.deepEqual(dateRange('2011-12-30', '2011-12-30', 'Pacific/Apia'), {
    start: '2011-12-30T10:00:00Z',
    end: '2011-12-30T10:00:00Z',
  })
})

test('A2-05: scheduled work uses first valid minute for gaps and first occurrence for repeats', () => {
  assert.equal(scheduledInstant('2025-03-30', '02:25', 'Europe/Berlin'), '2025-03-30T01:00:00Z')
  assert.equal(scheduledInstant('2024-10-06', '02:15', 'Australia/Lord_Howe'), '2024-10-05T15:30:00Z')
  assert.equal(scheduledInstant('2011-12-30', '18:17', 'Pacific/Apia'), '2011-12-30T10:00:00Z')
  assert.equal(scheduledInstant('2025-10-26', '02:30', 'Europe/Berlin'), '2025-10-26T00:30:00Z')
  assert.equal(scheduledInstant('2025-10-26', '03:30', 'Europe/Berlin'), '2025-10-26T02:30:00Z')
  assert.throws(() => scheduledInstant('2025-10-26', '24:00', 'UTC'), RangeError)
  assert.throws(() => scheduledInstant('2025-10-26', '2:30', 'Europe/Berlin'), RangeError)
})

test('A2-05: integer seconds, numeric(12,2), exact comparison and integer currency minor units', () => {
  assert.equal(workSeconds(0), 0)
  assert.equal(workSeconds(3601), 3601)
  for (const invalid of [-1, 0.1, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => workSeconds(invalid), RangeError)
  }
  assert.equal(points('3.5'), '3.50')
  assert.equal(points('9999999999.99'), '9999999999.99')
  for (const invalid of ['10000000000', '2.001', '-5', '12e3', '3,4']) {
    assert.throws(() => points(invalid), RangeError)
  }
  assert.equal(compareDecimal('1.004', '1.003'), 1)
  assert.equal(compareDecimal('9007199254740993.00001', '9007199254740993.00002'), -1)
  assert.equal(compareDecimal('0.010', '0.01'), 0)
  assert.equal(compareDecimal('-0.09', '-0.1'), 1)
  assert.deepEqual(money(2500, 'RUB'), { minorUnits: 2500, currency: 'RUB' })
  assert.throws(() => money(2.5, 'USD'), RangeError)
  assert.throws(() => money(100, 'ru'), RangeError)
})
