import assert from 'node:assert/strict'
import { test } from 'node:test'
import { axisDay, calendarDay, calendarPeriod, decimalText } from '../../apps/web/src/display-format.js'
import { formatDate } from '../../apps/web/src/projects.js'

test('B2-05 A2-05: work days use the selected language without moving at a time zone boundary', () => {
  const leap = '2028-02-29'
  assert.match(calendarDay(leap, 'ru'), /29\s+фев.*2028/)
  assert.match(calendarDay(leap, 'en'), /29\s+Feb.*2028/)
  for (const zone of ['Pacific/Honolulu', 'Pacific/Kiritimati', 'America/Los_Angeles', 'Europe/Moscow']) {
    assert.equal(formatDate(leap, 'ru', zone, true), calendarDay(leap, 'ru'))
    assert.equal(formatDate('2027-03-14', 'en', zone), calendarDay('2027-03-14', 'en'))
  }
  assert.match(formatDate('2027-03-14T00:01:00Z', 'en', 'America/Los_Angeles', true), /13 Mar 2027.*16:01/)
  assert.match(formatDate('2027-03-14T00:01:00Z', 'en', 'Europe/Moscow', true), /14 Mar 2027.*03:01/)
})
test('B2-05: missing and invalid dates stay empty, distinct from a valid partial range', () => {
  for (const input of [undefined, null, '', '2027-02-29', '2027-13-01', '2027-05-01T00:00:00Z', 'bad']) {
    assert.equal(calendarDay(input, 'ru'), '—')
    assert.equal(calendarDay(input, 'en', '…'), '…')
  }
  assert.equal(calendarPeriod(null, '2027-01-31', 'en'), '— – ' + calendarDay('2027-01-31', 'en'))
  assert.equal(
    calendarPeriod('2027-12-30', '2028-01-03', 'ru'),
    calendarDay('2027-12-30', 'ru') + ' – ' + calendarDay('2028-01-03', 'ru'),
  )
})

test('B2-05: timeline axes agree on day and month with the full date and retain decimal scale', () => {
  assert.equal(axisDay('2027-03-05', 'en'), '05/03')
  assert.equal(axisDay('2027-03-05', 'ru'), '05.03')
  assert.equal(axisDay('2027-02-29', 'ru'), '—')
  assert.equal(decimalText('9007199254740993.000010', 'ru'), '9007199254740993,000010')
  assert.equal(decimalText('0.000007', 'en'), '0.000007')
})
