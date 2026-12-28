import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reportPeriod } from '../../packages/domain/src/report-series.js'
import {
  controlChart,
  cumulativeFlow,
  queueReport,
  type Observation,
} from '../../packages/domain/src/report-flow.js'
import { forecast } from '../../packages/domain/src/report-forecast.js'

const project = '10000000-0000-4000-8000-000000000001'
const date = (day: number, h = 0) => new Date(Date.UTC(2026, 1, day, h))
const period = (from = '2026-02-01', to = '2026-03-01', timezone = 'UTC') =>
  reportPeriod({ report: 'QUEUE', source_type: 'PROJECT', source_id: project, from, to, timezone }, date(100))
const event = (issue_id: string, day: number, h: number, patch: Partial<Observation>): Observation => ({
  issue_id,
  at: date(day, h),
  ...patch,
})
const status = (hour: number, status_id: string, issue = 'i', day = 10) =>
  event(issue, day, hour, { status_id })
const columns = [
  { id: 'a', name: 'Активно', statuses: ['work', 'review'] },
  { id: 'b', name: 'Проверено', statuses: ['done'] },
]
const selected = new Set(columns[0]!.statuses)
const visits = [
  status(9, 'work'),
  status(10, 'review'),
  status(11, 'waiting'),
  status(14, 'work'),
  status(17, 'done'),
]

test('P5-04 AC-P5-02: 09–11 and 14–17 are five hours, never eight. The final column receives one issue', () => {
  const p = period('2026-02-09', '2026-02-10')
  const stats = controlChart(visits, p, selected)
  assert.deepEqual(stats, {
    count: 1,
    mean_seconds: 18000,
    median_seconds: 18000,
    p95_seconds: 18000,
    items: [{ issue_id: 'i', exit_at: date(10, 17).toISOString(), seconds: 18000 }],
  })
  assert.deepEqual(
    cumulativeFlow(visits, p, columns).days.map((d) => d.counts),
    [
      [0, 0, 0],
      [0, 1, 0],
    ],
  )
})
test('P5-04: control chart includes earlier visits, excludes unfinished reentry, and uses nearest rank even for a sparse sample', () => {
  const p = period('2026-02-10', '2026-02-10')
  const changes = [
    status(10, 'work', 'i', 9),
    status(12, 'done', 'i', 9),
    status(17, 'work', 'old', 9),
    status(18, 'done', 'old', 9),
    ...visits,
    status(18, 'work', 'b'),
    status(19, 'done', 'b'),
    status(20, 'work', 'old'),
    event('i', 10, 21, { estimate: 8 }),
    status(1, 'work', 'i', 11),
  ]
  const stats = controlChart(changes, p, selected)
  assert.equal(stats.count, 2)
  assert.equal(stats.mean_seconds, 14400)
  assert.equal(stats.median_seconds, 14400)
  assert.equal(stats.p95_seconds, 25200)
  assert.equal(controlChart([...visits, status(18, 'review')], p, selected).count, 0)
  const flow = cumulativeFlow(
    [...changes, status(3, 'missing', 'z', 11)],
    period('2026-02-09', '2026-02-11'),
    columns,
  )
  assert.deepEqual(
    flow.days.map((d) => d.counts),
    [
      [0, 2, 0],
      [1, 2, 0],
      [2, 1, 1],
    ],
  )
  const future = period('2027-01-01', '2027-01-02')
  assert.deepEqual(cumulativeFlow(changes, future, columns).days, [])
  assert.equal(queueReport(changes, future, [], new Map()).items.length, 0)
})
test('P5-04 P5-06: local dates cross a DST gap without creating phantom days or inventing a one-hour interval', () => {
  const p = period('2026-03-08', '2026-03-09', 'America/New_York')
  const changes = [status(6, 'work', 'a', 36), status(7, 'done', 'a', 36), status(4, 'work', 'b', 37)]
  assert.equal(controlChart(changes, p, selected).mean_seconds, 3600)
  assert.deepEqual(
    cumulativeFlow(changes, p, columns).days.map((d) => d.counts),
    [
      [0, 1, 0],
      [1, 1, 0],
    ],
  )
})
const target = { id: project, name: 'Оплата', created_at: date(-120) }
const history = (values: number[]) => [
  event('active', 1, 12, { member: true, estimate: 11 }),
  ...values.flatMap((amount, i) => [
    event(String(i), 2 + 7 * i, 0, { member: true, estimate: amount }),
    event(String(i), 3 + 7 * i, 1, { done: true }),
  ]),
]
test('P5-05 AC-P5-03: four complete weeks 0 4 6 8 have median 5 and predict three weeks for 11, while 0 0 0 8 cannot predict', () => {
  const p = period()
  const { forecast: a, series } = forecast(history([0, 4, 6, 8]), p, target, 'POINTS')
  assert.deepEqual(
    a.weeks.map((w) => w.amount),
    [0, 4, 6, 8],
  )
  assert.equal(a.weeks[0]!.start, '2026-02-02')
  assert.equal(a.median, 5)
  assert.equal(a.remaining_weeks, 3)
  assert.equal(series.totals.scope, 29)
  assert.equal(series.totals.done, 18)
  assert.equal(a.remaining, 11)
  const b = forecast(history([0, 0, 0, 8]), p, target, 'POINTS').forecast
  assert.equal(b.reason, 'NO_THROUGHPUT')
  assert.equal(b.remaining_weeks, null)
})
test('P5-05: require membership at the last DONE transition and at week end, use the historical amount, and count only one result per item per week', () => {
  const p = period()
  const changes = [
    event('a', 1, 2, { member: true, estimate: 2 }),
    event('b', 1, 3, { member: true, estimate: 6 }),
    event('c', 1, 4, { member: false, estimate: 7 }),
    event('a', 3, 2, { done: true }),
    event('b', 3, 3, { done: true }),
    event('c', 3, 4, { done: true }),
    event('a', 4, 2, { done: false }),
    event('b', 4, 3, { member: false }),
    event('c', 4, 4, { member: true }),
    event('a', 5, 0, { estimate: 3.55 }),
    event('a', 5, 2, { done: true }),
    event('a', 5, 3, { estimate: 8 }),
    event('a', 5, 4, { done: true }),
    event('c', 10, 4, { done: false }),
    event('c', 11, 4, { done: true }),
    event('c', 15, 1, { done: false }),
    event('a', 22, 4, { done: false }),
    event('a', 22, 5, { done: true }),
    event('c', 23, 2, { done: true }),
  ]
  const a = forecast(changes, p, target, 'POINTS')
  assert.deepEqual(
    a.forecast.weeks.map((w) => w.amount),
    [3.55, 0, 8, 7],
  )
  assert.equal(a.forecast.remaining_weeks, 0)
  assert.equal(a.series.totals.count, 2)
  assert.equal(a.series.counts.REMOVED, 1)
  assert.equal(a.series.totals.scope, 15)
  assert.deepEqual(
    forecast(changes, p, target, 'COUNT').forecast.weeks.map((w) => w.amount),
    [1, 0, 1, 1],
  )
})
test('P5-05: unknown and missing history are distinct from zero work. Weeks begin at local midnight and exclude the current partial week', () => {
  const p = period('2026-02-01', '2026-03-04', 'Asia/Tokyo')
  const missing = forecast(
    [event('a', 1, 0, { member: true, estimate: null })],
    p,
    target,
    'SECONDS',
  ).forecast
  assert.equal(missing.reason, 'UNKNOWN_ESTIMATES')
  assert.equal(
    forecast(history([1, 1, 1, 1]), p, { ...target, created_at: date(11) }, 'SECONDS').forecast.reason,
    'SHORT_HISTORY',
  )
  const done = forecast(
    [
      event('a', 1, 15, { member: true, estimate: 5, done: true }),
      event('b', 2, 16, { member: true, estimate: 1 }),
      event('b', 1 + 28, 16, { done: true }),
    ],
    p,
    target,
    'SECONDS',
  )
  assert.deepEqual(
    done.forecast.weeks.map((w) => w.amount),
    [5, 0, 0, 0],
  )
  assert.equal(done.forecast.remaining_weeks, 0)
  assert.equal(
    forecast([event('a', 0, 10, { member: true, estimate: 2, done: true })], p, target, 'SECONDS').forecast
      .median,
    0,
  )
})
test('P5-06: unique completions per day, age and last resolution use history, logged hours stay with the author when reassigned', () => {
  const changes = [
    event('a', 8, 6, { assignee_id: 'alice', remaining_seconds: 200 }),
    event('d', 8, 7, { done: true }),
    event('b', 9, 0, { done: false }),
    event('a', 10, 1, { done: true }),
    event('a', 10, 2, { done: false }),
    event('b', 10, 3, { done: true }),
    event('a', 10, 4, { done: true }),
    event('b', 10, 5, { done: false }),
    event('a', 10, 6, { done: false, assignee_id: 'ivan', remaining_seconds: 100 }),
    event('b', 10, 7, { done: true }),
    event('c', 10, 8, { assignee_id: null, remaining_seconds: null }),
    event('a', 11, 1, { remaining_seconds: 50 }),
    event('b', 12, 4, { done: false }),
  ]
  const q = queueReport(
    changes,
    period('2026-02-10', '2026-02-11'),
    [{ author_id: 'alice', seconds: 3600 }],
    new Map([
      ['alice', 'Анна'],
      ['ivan', 'Иван'],
    ]),
  )
  assert.deepEqual(q.days, [
    { date: '2026-02-10', created: 1, completed: 2 },
    { date: '2026-02-11', created: 0, completed: 0 },
  ])
  assert.equal(q.open.count, 2)
  assert.equal(q.resolved.count, 1)
  assert.equal(q.resolved.median_seconds, 31 * 3600)
  assert.equal(q.items.find((i) => i.issue_id === 'c')!.seconds, 40 * 3600 - 0.001)
  assert.deepEqual(q.workload, [
    { user_id: null, name: null, count: 1, remaining_seconds: 0, logged_seconds: 0 },
    { user_id: 'ivan', name: 'Иван', count: 1, remaining_seconds: 50, logged_seconds: 0 },
    { user_id: 'alice', name: 'Анна', count: 0, remaining_seconds: 0, logged_seconds: 3600 },
  ])
})
