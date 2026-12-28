import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PlanIssue, PlanAllocation } from '../../packages/contracts/src/plans.js'
import {
  planSpan,
  planScale,
  hierarchyFor,
  dependencyCycle,
  selectChanges,
  weekOf,
  sprintDays,
  duration,
  capacityRatio,
  allocationCsv,
  columnOrder,
  moveItem,
} from '../../apps/web/src/plan-model.js'

test('P3-01 P3-02 даты на шкале включительны, обрезка сохраняет границы и порядок столбцов', () => {
  const scale = planScale('2028-02-27', '2028-03-01')
  assert.equal(scale.days, 4)
  assert.deepEqual(planSpan(scale, '2028-02-26', '2028-02-28'), { offset: 0, width: 50 })
  assert.deepEqual(planSpan(scale, '2028-02-29', '2028-03-02'), { offset: 50, width: 50 })
  assert.equal(planSpan(scale, '2028-03-02', '2028-03-03'), null)
  assert.equal(planSpan(scale, null, '2028-02-28'), null)
  assert.equal(planScale('2027-01-01', '2027-12-31').marks.length <= 12, true)
  assert.deepEqual(columnOrder(['STATUS', 'TEAM', 'KEY'], false), ['STATUS', 'KEY'])
  assert.deepEqual(moveItem(['team', 'dates', 'status'], 2, -1), ['team', 'status', 'dates'])
  assert.deepEqual(moveItem(['team', 'dates'], 0, -1), ['team', 'dates'])
})
test('P3-01 AC-P3-03 цикл не зацикливает цепочку, неразрешённые идентификаторы не показываются', () => {
  const root = {
    issue_id: 'epic',
    level: 1,
    initiative_id: 'i',
    parent_id: null,
    key: 'P-1',
    summary: 'Эпик',
  }
  const child = {
    issue_id: 'task',
    level: 0,
    parent_id: 'epic',
    initiative_id: null,
    key: 'P-2',
    summary: 'Задача',
  }
  const rows = hierarchyFor({
    issues: [child],
    ancestors: [root],
    initiatives: [{ id: 'i', name: 'Инициатива', project_id: 'project' }],
  })
  assert.deepEqual(
    rows('task').map((row) => row.title),
    ['Инициатива', 'P-1 · Эпик'],
  )
  const cyclic = hierarchyFor({
    issues: [child],
    ancestors: [{ ...root, parent_id: 'task', initiative_id: null }],
    initiatives: [],
  })
  assert.equal(cyclic('task').length, 1)
  const errors = ['epic', 'task', 'epic'].map((message, i) => ({
    code: 'DEPENDENCY_CYCLE',
    field: 'cycle',
    message,
    position: i + 1,
  }))
  const visible = new Map<string, typeof root | typeof child>([
    ['epic', root],
    ['task', child],
  ])
  assert.deepEqual(dependencyCycle({ errors }, visible), [root, child, root])
  assert.deepEqual(
    dependencyCycle(
      { errors: [...errors, { code: 'DEPENDENCY_CYCLE', message: 'hidden', field: 'cycle' }] },
      visible,
    ),
    [],
  )
})
test('P3-03 AC-Q2-04 применяются только явно выбранные доступные строки', () => {
  const rows = [
    { issue_id: 'a', can_apply: true },
    { issue_id: 'b', can_apply: false },
    { issue_id: 'c', can_apply: true, stale: true },
  ] as PlanIssue[]
  assert.deepEqual(selectChanges(rows, ['a', 'b', 'c', 'unknown']), ['a'])
  assert.deepEqual(selectChanges(rows, []), [])
})
test('P3-04 AC-P3-01 спринт в часовом поясе плана и неделя с понедельника, нулевой лимит', () => {
  assert.deepEqual(
    sprintDays({ starts_at: '2027-01-03T22:00:00Z', ends_at: '2027-01-10T18:00:00Z' }, 'Europe/Moscow'),
    { period_start: '2027-01-04', period_end: '2027-01-10' },
  )
  assert.deepEqual(weekOf('2027-01-10'), { period_start: '2027-01-04', period_end: '2027-01-10' })
  assert.equal(capacityRatio(null, 'ru'), '—')
  assert.equal(capacityRatio(1.15, 'ru'), '115%')
})
test('P3-05 AC-P3-02 75% и два дня отпуска дают 46 часов. CSV сохраняет пустые связи отпуска', () => {
  assert.equal(duration('percent', '75')! + duration('days', '2')!, 46 * 3600)
  assert.equal(duration('percent', '1'), 1440)
  assert.equal(duration('seconds', '0'), 0)
  assert.equal(duration('days', '-2'), null)
  assert.equal(duration('percent', '4.333'), null)
  assert.equal(duration('seconds', '2.1'), null)
  const rows: PlanAllocation[] = [
    { user_id: 'person', kind: 'LEAVE', week_start: '2027-01-04', seconds: 57600, issue_id: null },
  ]
  assert.equal(allocationCsv(rows).split('\n')[1], 'person,2027-01-04,,LEAVE,57600,,')
})
