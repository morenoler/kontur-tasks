import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calendarStep, duePeriod, matchesDue, moveMonth } from '../../apps/web/src/home-dates.js'
import { firstFocus, lastFocus } from '../../apps/web/src/view-dates.js'

test('B2-04: home accepts real dates and ignores malformed or out-of-range query values', () => {
  for (const value of ['today', 'overdue', '2028-02-29']) assert.equal(duePeriod(value), value)
  for (const value of [null, '', '2027-02-29', '2027-15-01', '2027-2-2', '0001-12-31', '9999-01-01']) {
    assert.equal(duePeriod(value), 'all')
  }
})

test('B2-04: day filters use the profile date and keep undated assignments in the unfiltered view', () => {
  const today = '2027-01-01'
  const dates = ['2026-12-31', today, '2027-01-02', null, undefined]
  const filter = (value: string) => dates.filter(day => matchesDue(day, duePeriod(value), today))
  assert.deepEqual(filter('all'), dates)
  assert.deepEqual(filter('overdue'), ['2026-12-31'])
  assert.deepEqual(filter('today'), [today])
  assert.deepEqual(filter('2027-01-02'), ['2027-01-02'])
  assert.deepEqual(filter('2027-01-03'), [])
})

test('Q1-08: day navigation crosses year boundaries and preserves the Monday-first week', () => {
  const sunday = '2027-01-03'
  assert.equal(calendarStep(sunday, 'Home'), '2026-12-28')
  assert.equal(calendarStep('2026-12-28', 'End'), sunday)
  assert.equal(calendarStep(sunday, 'ArrowUp'), '2026-12-27')
  assert.equal(calendarStep(sunday, 'ArrowDown'), '2027-01-10')
  assert.equal(calendarStep('2027-01-01', 'ArrowLeft'), '2026-12-31')
  assert.equal(calendarStep('2026-12-31', 'ArrowRight'), '2027-01-01')
  assert.equal(calendarStep(sunday, 'Tab'), null)
  assert.equal(calendarStep(sunday, 'Enter'), null)
})

test('Q1-08: the month cursor clamps leap dates and both calendar limits', () => {
  assert.equal(moveMonth('2027-01-31', 1), '2027-02-28')
  assert.equal(calendarStep('2028-03-31', 'PageUp'), '2028-02-29')
  assert.equal(calendarStep('2026-12-31', 'PageDown'), '2027-01-31')
  for (const key of ['Home', 'ArrowLeft', 'ArrowUp', 'PageUp']) {
    assert.equal(calendarStep(firstFocus, key), firstFocus)
  }
  for (const key of ['End', 'ArrowRight', 'ArrowDown', 'PageDown']) {
    assert.equal(calendarStep(lastFocus, key), lastFocus)
  }
})
