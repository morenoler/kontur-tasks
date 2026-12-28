import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PlanAllocation } from '../../packages/contracts/src/plans.js'
import { reviewAllocations } from '../../apps/web/src/allocation-review.js'

const work: PlanAllocation = {
  user_id: 'u',
  week_start: '2027-01-04',
  kind: 'WORK',
  issue_id: 'i',
  seconds: 7200,
}
const leave: PlanAllocation = { ...work, kind: 'LEAVE', issue_id: null, seconds: 28800 }

test('P3-05 AC-P3-02 B2-05: перестановка строк не меняет назначения, одинаковые учитываются по отдельности', () => {
  const before = [work, leave, work, work]
  assert.deepEqual(reviewAllocations(before, [work, work, work, leave]), {
    affected: [],
    added: 0,
    removed: 0,
    unchanged: 4,
    overloads: 0,
    before: 50400,
    after: 50400,
  })
  const result = reviewAllocations(before, [work, leave, leave, leave])
  assert.equal(result.added, 2)
  assert.equal(result.removed, 2)
  assert.equal(result.unchanged, 2)
  assert.equal(result.affected.length, 1)
  assert.deepEqual(result.affected[0]!.removed, [{ allocation: work, count: 2 }])
  assert.deepEqual(result.affected[0]!.added, [{ allocation: leave, count: 2 }])
  assert.equal(result.affected[0]!.after, 93600)
  assert.equal(reviewAllocations(before, []).removed, 4)
})
test('P3-05 AC-P3-02: полный объём включает неизменные записи, отпуск и другие работы, перегрузка только свыше 40 часов', () => {
  const long = { ...work, seconds: 115200, week_start: '2027-01-11' }
  const absence = { ...leave, week_start: long.week_start }
  const other: PlanAllocation = { ...absence, kind: 'OTHER', seconds: 1 }
  const before = [work, long]
  const equal = reviewAllocations(before, [work, long, absence])
  assert.equal(equal.overloads, 0)
  assert.equal(equal.affected[0]!.after, 144000)
  const result = reviewAllocations(before, [
    { ...work, issue_id: 'changed' },
    long,
    absence,
    other,
    { ...work, user_id: 'v' },
  ])
  assert.equal(result.overloads, 1)
  assert.equal(result.affected[0]!.after, 144001)
  assert.equal(result.affected[0]!.before, 115200)
  assert.equal(result.affected[1]!.before, result.affected[1]!.after)
  assert.equal(result.affected[1]!.added[0]!.allocation.issue_id, 'changed')
  assert.equal(result.affected[2]!.user_id, 'v')
})
