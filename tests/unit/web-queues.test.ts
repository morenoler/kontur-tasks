import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ServiceQueue, SlaCalendar, SlaPolicy } from '../../packages/contracts/src/service-queues.js'
import {
  queueTree,
  queueDescendants,
  slaFilter,
  calendarIssue,
  formatBudget,
  policyIssue,
  insertPolicy,
  nextPolicy,
  eventKey,
  chosenEvent,
} from '../../apps/web/src/queue-model.js'

const queue = (id: string, parent_id: string | null, position: number): ServiceQueue => ({
  id,
  parent_id,
  is_default: false,
  position,
  columns: ['key'],
  name: id,
  jql: '',
  sla: null,
  project_id: 'project',
  version: 1,
  count: 0,
})
test('S1-05 дерево очередей сохраняет порядок, не теряет записи при пагинации и исключает циклы', () => {
  const rows = [
    queue('beta', null, 2),
    queue('child', 'alpha', 1),
    queue('grandchild', 'child', 0),
    queue('alpha', null, 0),
  ]
  assert.deepEqual(
    queueTree(rows).map(({ queue, level }) => [queue.id, level]),
    [
      ['alpha', 0],
      ['child', 1],
      ['grandchild', 2],
      ['beta', 0],
    ],
  )
  assert.deepEqual([...queueDescendants(rows, 'alpha')], ['alpha', 'child', 'grandchild'])
  assert.equal(queueTree([rows[1]!])[0]?.level, 0)
  assert.equal(queueTree([queue('a', 'b', 0), queue('b', 'a', 0)]).length, 2)
})
test('S1-05 фильтр по остаточному времени допускает отрицательные границы и нулевой остаток', () => {
  assert.equal(slaFilter('', '', '', ''), null)
  assert.equal(slaFilter('FIRST_RESPONSE', 'RUNNING', '7', '5'), undefined)
  assert.deepEqual(slaFilter('RESOLUTION', 'BREACHED', '-300', '0'), {
    metric: 'RESOLUTION',
    state: 'BREACHED',
    remaining_min: -300,
    remaining_max: 0,
  })
  assert.equal(slaFilter('', '', '0.1', ''), undefined)
  assert.equal(formatBudget(-3601, 'ru'), '−1 ч 0 мин 1 с')
  assert.equal(formatBudget(0, 'en'), '0 s')
})

const calendar: SlaCalendar = {
  code: 'SHIFT',
  name: 'Дежурства',
  time_zone: 'Europe/Berlin',
  week: [{ weekday: 7, start: '22:00', end: '02:00' }],
  exceptions: [],
}
test('S1-07 календарь обнаруживает пересечение после полуночи и корректно допускает соприкасающиеся интервалы', () => {
  const add = (start: string) => ({
    ...calendar,
    week: [...calendar.week, { weekday: 1, start, end: '24:00' }],
  })
  assert.equal(calendarIssue(add('01:30')), 'overlap')
  assert.equal(calendarIssue(add('02:00')), null)
  assert.equal(calendarIssue({ ...calendar, time_zone: 'Invalid/Local' }), 'zone')
  assert.equal(
    calendarIssue({ ...calendar, week: [{ weekday: 1, start: '09:00', end: '09:00' }] }),
    'interval',
  )
  assert.equal(
    calendarIssue({
      ...calendar,
      exceptions: [
        { date: '2027-01-01', ranges: [] },
        { date: '2027-01-01', ranges: [] },
      ],
    }),
    'duplicateDate',
  )
})
test('S1-06 каждая метрика заканчивается общим правилом, свойство события статуса передаётся по ID', () => {
  const initial: SlaPolicy = {
    metric: 'FIRST_RESPONSE',
    priority: 2,
    calendar: calendar.code,
    start: ['CREATED'],
    finish: ['AGENT_REPLIED'],
    when: {},
    target_seconds: 600,
    pause_status_ids: [],
  }
  const final: SlaPolicy = { ...initial, metric: 'RESOLUTION', finish: ['DONE'] }
  const special = { ...initial, priority: 1, when: { priority_id: 'urgent' } }
  assert.equal(policyIssue([initial, final, special], [calendar]), null)
  assert.equal(policyIssue([special, final], [calendar]), 'fallback')
  assert.equal(policyIssue([special, final, { ...initial, priority: 1 }], [calendar]), 'priority')
  assert.equal(policyIssue([initial, { ...final, start: [] }], [calendar]), 'events')
  assert.deepEqual(chosenEvent(eventKey({ status_id: 'status' })), { status_id: 'status' })
  assert.deepEqual(chosenEvent(eventKey('AGENT_REPLIED')), 'AGENT_REPLIED')
})
test('S1-06 новая условная цель становится перед общим правилом без перестановки остальных приоритетов', () => {
  const fallback: SlaPolicy = {
    metric: 'FIRST_RESPONSE',
    priority: 1,
    calendar: calendar.code,
    target_seconds: 3600,
    when: {},
    start: ['CREATED'],
    pause_status_ids: [],
    finish: ['AGENT_REPLIED'],
  }
  const rules = [fallback, { ...fallback, metric: 'RESOLUTION' as const }]
  const item = nextPolicy(rules, 'FIRST_RESPONSE')
  const changed = insertPolicy(rules, { ...item, when: { channel: 'CHAT' } })
  assert.equal(policyIssue(changed, [calendar]), null)
  assert.deepEqual(
    changed.map((v) => v.priority),
    [2, 1, 1],
  )
  assert.equal(fallback.priority, 1)
})
