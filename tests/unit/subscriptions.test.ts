import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextOccurrence } from '../../packages/domain/src/subscriptions.js'
test('W4-06 A2-05: a skipped Sunday minute runs at the gap boundary, a repeated minute only on the first pass', () => {
  const next = (time: string, now: string) =>
    nextOccurrence(
      { schedule: { weekdays: [7], time }, timezone: 'America/New_York' },
      new Date(now),
    ).toISOString()
  assert.equal(next('02:25', '2026-03-07T12:00:00Z'), '2026-03-08T07:00:00.000Z')
  assert.equal(next('01:10', '2026-11-01T02:00:00Z'), '2026-11-01T05:10:00.000Z')
  assert.equal(next('01:10', '2026-11-01T05:10:00Z'), '2026-11-08T06:10:00.000Z')
  assert.equal(next('01:10', '2026-11-01T06:05:00Z'), '2026-11-08T06:10:00.000Z')
})
