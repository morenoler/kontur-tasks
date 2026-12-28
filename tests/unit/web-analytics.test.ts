import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reportQuery } from '../../packages/contracts/src/reports.js'
import { dashboardOperations, type DashboardWidget } from '../../packages/contracts/src/dashboards.js'
import {
  reportKinds,
  defaultsFor,
  readyToQuery,
  combineFilter,
  buildWidgetQuery,
  widgetLayout,
  moveWidget,
  groupingFor,
  summarySeries,
  flowBands,
} from '../../apps/web/src/analytics-model.js'

const id = '00000000-0000-4000-8000-000000000001'
const number: DashboardWidget = {
  title: 'Просрочено',
  source_type: 'PROJECT',
  source_id: id,
  type: 'NUMBER',
  metric: 'COUNT',
  group_fields: [],
  overdue: true,
  period: 'ALL',
  days: 30,
  width: 4,
  height: 2,
}

test('P5-04 P5-05 P5-06 только подходящие источнику отчёты и обязательные параметры', () => {
  const board = reportKinds('BOARD', false)
  assert.ok(board.includes('CONTROL') && board.includes('FLOW') && board.includes('QUEUE'))
  assert.ok(!board.includes('EPIC') && !board.includes('VELOCITY'))
  assert.ok(reportKinds('BOARD', true).includes('VELOCITY'))
  assert.ok(reportKinds('PROJECT').includes('RELEASE'))
  assert.ok(reportKinds('PROJECT').includes('DELIVERY'))
  assert.ok(reportKinds('FILTER').includes('CUSTOM'))
  assert.ok(!reportKinds('SPRINT').includes('CUSTOM'))
  for (const kind of ['CONTROL', 'EPIC', 'RELEASE', 'DELIVERY'] as const)
    assert.equal(readyToQuery(kind, defaultsFor(kind)), false)
  assert.equal(readyToQuery('DELIVERY', { service: 'api', environment: ' ' }), false)
  assert.equal(readyToQuery('DELIVERY', { service: 'api', environment: 'test' }), true)
  assert.equal(readyToQuery('CONTROL', { column_ids: [id] }), true)
  assert.equal(readyToQuery('EPIC', { epic_id: id }), true)
  assert.equal(readyToQuery('RELEASE', { release_id: id }), true)
  assert.equal(readyToQuery('CUSTOM', { group_fields: ['STATUS', 'STATUS'] }), false)
  assert.equal(readyToQuery('CUSTOM', defaultsFor('CUSTOM')), true)
})

test('P5-07 ширина и порядок закрытых виджетов сохраняются. Открытые отправляются без серверного ID', () => {
  const blank = { id, restricted: true as const, height: 1, width: 12 }
  const opened = { id, ...number }
  const original = [blank, opened]
  const layout = widgetLayout(original)
  assert.deepEqual(layout, [blank, number])
  assert.deepEqual(moveWidget(layout, 0, 1), [number, blank])
  assert.deepEqual(moveWidget(layout, 0, -1), layout)
  assert.ok('id' in original[1]!)
  const save = dashboardOperations.find((o) => o.id === 'dashboard.update')!.request!
  assert.ok(save.safeParse({ widgets: layout }).success)
  assert.equal(save.safeParse({ widgets: original }).success, false)
  assert.deepEqual(groupingFor('NUMBER', ['PROJECT', 'STATUS']), [])
  assert.deepEqual(groupingFor('MATRIX', ['STATUS']), ['STATUS', 'ASSIGNEE'])
  assert.deepEqual(groupingFor('MATRIX', ['ASSIGNEE']), ['ASSIGNEE', 'STATUS'])
  assert.deepEqual(groupingFor('PIE', ['TYPE', 'LABEL']), ['TYPE'])
})

test('P5-07 временный фильтр объединяется со статическим, границы расчёта включительны и учитывают календарь пользователя', () => {
  const jql = 'summary ~ "ORDER BY" OR status = Open ORDER BY key DESC'
  const extra = 'priority = High'
  assert.equal(
    combineFilter(jql, extra),
    '(summary ~ "ORDER BY" OR status = Open) AND (priority = High) ORDER BY key DESC',
  )
  assert.equal(combineFilter(undefined, ''), undefined)
  const query = buildWidgetQuery({ ...number, filter_jql: jql }, extra, 'Europe/Berlin', '2026-03-30')
  assert.equal(query.from, '2026-03-01')
  assert.equal(query.to, '2026-03-30')
  assert.equal(query.settings?.overdue, true)
  assert.equal(query.report, 'CUSTOM')
  assert.ok(reportQuery.safeParse(query).success)
  assert.equal(buildWidgetQuery({ ...number, days: 1 }, '', 'Asia/Tokyo', '2027-01-01').from, '2027-01-01')
})

test('P5-04 P5-06 группировка слоёв накопительной диаграммы и выбор меток сохраняют крайние точки', () => {
  const days = [
    { date: '2026-12-01', counts: [2, 1, 0] },
    { date: '2026-12-02', counts: [1, 3, 1] },
  ]
  assert.deepEqual(flowBands(days), [
    [2, 1],
    [3, 4],
    [3, 5],
  ])
  assert.deepEqual(summarySeries(0, 4), [])
  assert.deepEqual(summarySeries(3, 6), [0, 1, 2])
  assert.deepEqual(summarySeries(13, 5), [0, 3, 6, 9, 12])
})
