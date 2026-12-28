import test from 'node:test'
import assert from 'node:assert/strict'
import { adjust, monthDays, monthStart, lanes, interval, addDays } from '../../apps/web/src/view-dates.js'

test('W3-02 AC-W3-02: inclusive date changes preserve calendar days, leap days and one-ended spans across DST', () => {
  const original = { start_date: '2027-01-30', due_date: '2027-02-02' }
  assert.deepEqual(adjust(original, 'shift', '2027-01-31', '2027-02-02'), {
    start_date: '2027-02-01',
    due_date: '2027-02-04',
  })
  assert.deepEqual(
    adjust({ start_date: null, due_date: '2027-03-27' }, 'shift', '2027-03-27', '2027-03-29'),
    { start_date: null, due_date: '2027-03-29' },
  )
  assert.deepEqual(adjust(original, 'start', '2027-01-30', '2027-02-04'), {
    start_date: '2027-02-02',
    due_date: '2027-02-02',
  })
  assert.deepEqual(adjust(original, 'end', '2027-02-02', '2027-01-29'), {
    start_date: '2027-01-30',
    due_date: '2027-01-30',
  })
  assert.deepEqual(adjust({ start_date: null, due_date: null }, 'schedule', '', '2028-02-29'), {
    start_date: null,
    due_date: '2028-02-29',
  })
  assert.equal(addDays('2028-02-28', 1), '2028-02-29')
  assert.equal(monthStart('2027-12-31', 1), '2028-01-01')
  assert.equal(interval({ start_date: null, due_date: null }), null)
  assert.equal(interval({ start_date: null, due_date: '2028-02-29' })?.first, '2028-02-29')
})
test('W3-02: a full grid starts Monday, splits a multi-week span and reserves a separate lane for overlaps', () => {
  const month = monthDays('2027-01-30')
  assert.equal(month[0], '2026-12-28')
  assert.equal(month.at(-1), '2027-01-31')
  const ranges = lanes(
    [
      { first: '2027-01-23', last: '2027-01-26' },
      { first: '2027-01-26', last: '2027-01-26' },
      { first: '2027-01-29', last: '2027-02-03' },
      { first: '2027-02-02', last: '2027-02-02' },
    ],
    '2027-01-25',
    7,
  )
  assert.deepEqual(
    ranges.map((r) => [r.start, r.span, r.row]),
    [
      [0, 2, 0],
      [1, 1, 1],
      [4, 3, 0],
    ],
  )
})
