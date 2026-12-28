import test from 'node:test'
import assert from 'node:assert/strict'
import {
  scheduleDay,
  firstFocus,
  lastFocus,
  moveFocus,
  adjust,
  monthDays,
  monthStart,
  lanes,
  interval,
  addDays,
} from '../../apps/web/src/view-dates.js'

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

test('W3-02: schedule links reject impossible dates and keep both navigation windows inside the supported years', () => {
  for (const value of [
    null,
    '2030-02-29',
    '2028-04-31',
    '2027-02-31',
    '2026-01-01T00:00',
    '0001-12-31',
    '9999-01-01',
    'bad',
  ]) {
    assert.equal(scheduleDay(value), null)
  }
  assert.equal(scheduleDay('2028-02-29'), '2028-02-29')
  assert.equal(moveFocus('2028-02-29', true, 1), '2028-03-01')
  assert.equal(moveFocus('2028-02-29', false, 1), '2028-03-21')
  assert.equal(moveFocus(firstFocus, false, -1), firstFocus)
  assert.equal(moveFocus(firstFocus, true, -1), firstFocus)
  assert.equal(moveFocus(lastFocus, false, 1), lastFocus)
  assert.equal(moveFocus(lastFocus, true, 1), '9998-12-01')
  for (const v of [firstFocus, lastFocus]) assert.ok(monthDays(v).every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))
})
test('W3-02: descending issue sort does not create extra calendar rows for non-overlapping events', () => {
  const reversed = ['2027-02-07', '2027-02-05', '2027-02-03', '2027-02-01'].map((d) => ({
    first: d,
    last: d,
  }))
  const slots = lanes(reversed, '2027-02-01', 7)
  assert.deepEqual(
    slots.map((s) => s.start),
    [0, 2, 4, 6],
  )
  assert.ok(slots.every((s) => s.row === 0))
  assert.equal(reversed[0]!.first, '2027-02-07')
})
