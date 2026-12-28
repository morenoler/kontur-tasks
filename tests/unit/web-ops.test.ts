import { test } from 'node:test'
import assert from 'node:assert/strict'
import { wallTimes, wallInput, shiftIssue, opsHref, delayIssue } from '../../apps/web/src/ops-model.js'

test('S2-03 смена сохраняет секунды, зоны с неполным часом и обе границы осеннего повторения часа', () => {
  assert.deepEqual(wallTimes('2027-03-28T02:25', 'Europe/Berlin'), [])
  assert.deepEqual(wallTimes('2027-10-31T02:25:37', 'Europe/Berlin'), [
    '2027-10-31T00:25:37.000Z',
    '2027-10-31T01:25:37.000Z',
  ])
  assert.deepEqual(wallTimes('2027-01-17T06:20', 'Asia/Kathmandu'), ['2027-01-17T00:35:00.000Z'])
  assert.deepEqual(wallTimes('2027-02-29T10:00', 'UTC'), [])
  assert.deepEqual(wallTimes('2027-01-17T10:00', 'Not/AZone'), [])
  assert.equal(wallInput('2027-01-17T00:35:02.173Z', 'Asia/Kathmandu'), '2027-01-17T06:20:02.173')
})
test('S2-03 соприкасающиеся смены допустимы, пересечение замен исключено, длительность и эскалация положительны', () => {
  const shift = {
    id: 'one',
    start_at: '2027-01-01T04:00:00Z',
    end_at: '2027-01-01T08:00:00Z',
    override: true,
  }
  const before = '2027-01-01T01:00:00Z'
  const after = '2027-01-01T12:00:00Z'
  assert.equal(shiftIssue([shift], '', before, shift.start_at, true), null)
  assert.equal(shiftIssue([shift], '', shift.end_at, after, true), null)
  assert.equal(shiftIssue([shift], '', before, after, true), 'overlap')
  assert.equal(shiftIssue([shift], '', before, after, false), null)
  assert.equal(shiftIssue([{ ...shift, override: false }], '', before, after, false), null)
  assert.equal(shiftIssue([shift], 'one', before, after, true), null)
  assert.equal(shiftIssue([shift], '', after, before, false), 'invalidPeriod')
  assert.equal(delayIssue(300, 600), false)
  assert.equal(delayIssue(300, 300), true)
  assert.equal(delayIssue(-1, 600), true)
})
test('S2-01 ссылка на инцидент оставляет идентификатор в границах параметра', () => {
  assert.equal(
    opsHref('HELP', 'svc', 'incidents', 'abc&role=owner'),
    '/p/HELP/ops?service=svc&tab=incidents&incident=abc%26role%3Downer',
  )
  assert.equal(
    opsHref('HELP', 'svc', 'changes', 'build1'),
    '/p/HELP/ops?service=svc&tab=changes&change=build1',
  )
  assert.equal(opsHref('HELP', 'svc', 'duty'), '/p/HELP/ops?service=svc&tab=duty')
})
