import { test } from 'node:test'
import assert from 'node:assert/strict'
import { replay, reportPeriod, type Change } from '../../packages/domain/src/report-series.js'

test('P5-02: local midnight excludes the following day across DST, keeps original scope and fractional estimates', () => {
  const asOf = new Date('2026-03-30T08:00:00Z')
  const period = reportPeriod(
    {
      timezone: 'Europe/Berlin',
      from: '2026-03-28',
      to: '2026-03-30',
      report: 'BURNUP',
      source_type: 'SPRINT',
      source_id: 'x',
    },
    asOf,
  )
  assert.equal(period.days[1]!.end - period.days[0]!.end, 23 * 3600000)
  const start = new Date('2026-03-28T18:00:00Z')
  const changes: Change[] = [
    { issue_id: 'a', at: start, kind: 'START', value: { estimate: 1.1, done: false } },
    { issue_id: 'b', at: start, kind: 'START', value: { estimate: 0.2, done: false } },
    {
      issue_id: 'b',
      at: new Date('2026-03-28T23:00:00Z'),
      kind: 'STATUS',
      value: { estimate: 0.2, done: true },
    },
    {
      issue_id: 'c',
      at: new Date('2026-03-29T22:00:00Z'),
      kind: 'JOIN',
      value: { estimate: null, done: false },
    },
    {
      issue_id: 'b',
      at: new Date('2026-03-30T02:00:00Z'),
      kind: 'STATUS',
      value: { estimate: 0.2, done: false },
    },
  ]
  const { series } = replay(
    { id: 's', name: 'Переход на летнее время', unit: 'POINTS', start, finish: null, changes },
    period,
  )
  assert.deepEqual(
    series.points.map((p) => [p.phase, p.remaining, p.unestimated]),
    [
      ['START', 1.3, 0],
      ['DAY', 1.3, 0],
      ['DAY', 1.1, 0],
      ['CURRENT', 1.3, 1],
    ],
  )
  assert.equal(series.actual, null)
})
