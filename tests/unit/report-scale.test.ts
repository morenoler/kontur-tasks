import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chartTicks, groupMarkers } from '../../apps/web/src/report-scale.js'

test('P5-01: discrete scales have only whole issue counts, points retain precision', () => {
  assert.deepEqual(chartTicks(1, 'COUNT'), [0, 1])
  assert.deepEqual(chartTicks(3, 'COUNT'), [0, 1, 2, 3])
  assert.deepEqual(chartTicks(501, 'COUNT'), [0, 125, 251, 376, 501])
  assert.deepEqual(chartTicks(1.5, 'POINTS'), [0, 0.375, 0.75, 1.125, 1.5])
})

test('P5-02: coinciding events share a marker without losing events or including adjacent periods', () => {
  function event(at: number, kind: 'JOIN' | 'LEAVE' = 'JOIN') {
    return { issue_id: String(at), kind, at: new Date(at).toISOString(), before: null, after: 1 }
  }
  const input = [event(-1), event(0), event(1, 'LEAVE'), event(500), event(1000), event(1001)]
  const groups = groupMarkers(input, 0, 1000)
  assert.deepEqual(
    groups.map((g) => [g.position, g.mixed, g.count]),
    [
      [68, true, 2],
      [333, false, 1],
      [598, false, 1],
    ],
  )
  assert.equal(input.length, 6)
  const many = Array.from({ length: 10000 }, () => event(42))
  const same = groupMarkers(many, 42, 0)
  assert.equal(same.length, 1)
  assert.equal(same[0]!.position, 333)
  assert.equal(same[0]!.count, many.length)
})
