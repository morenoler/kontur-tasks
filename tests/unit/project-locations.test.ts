import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReportQuery } from '../../packages/contracts/src/reports.js'
import { boardRoute, projectRoute } from '../../apps/web/src/projects.js'
import { projectReport, reportParams, validReportDates } from '../../apps/web/src/report-location.js'

const fallback: ReportQuery = {
  source_id: '10000000-0000-4000-8000-000000000001',
  source_type: 'PROJECT',
  from: '2027-01-01',
  to: '2027-01-31',
  timezone: 'Europe/Moscow',
  report: 'BURNUP',
  unit: 'COUNT',
}
const project = { key: 'SHOP', board_id: 'board A' }

test('B2-03 P1-01 P2-01: backlog links keep board filters, never combine a sprint and the backlog', () => {
  const filters = new URLSearchParams({
    view: 'BACKLOG',
    board_id: 'other',
    q: 'чек & сумма',
    group_by: 'VERSION',
    sprint_id: 's',
    quick_filter_ids: 'a,b',
  })
  assert.equal(projectRoute({ ...project, start_view: 'backlog' }), '/p/SHOP/backlog?board_id=board%20A')
  const backlog = new URL(boardRoute(project, filters, 'backlog', 's'), 'https://example.test')
  assert.equal(backlog.pathname, '/p/SHOP/backlog')
  assert.deepEqual(Object.fromEntries(backlog.searchParams), {
    board_id: 'other',
    q: 'чек & сумма',
    group_by: 'VERSION',
    quick_filter_ids: 'a,b',
  })
  const live = new URL(boardRoute(project, backlog.searchParams, 'board', 'next'), 'https://example.test')
  assert.deepEqual(Object.fromEntries(live.searchParams), {
    board_id: 'other',
    q: 'чек & сумма',
    quick_filter_ids: 'a,b',
    sprint_id: 'next',
  })
  assert.equal(filters.get('sprint_id'), 's')
  assert.equal(boardRoute(project, new URLSearchParams(), 'board'), '/p/SHOP/board?board_id=board+A')
  assert.equal(projectRoute({ ...project, start_view: 'reports' }), '/p/SHOP/reports')
})

test('B2-03 P5-07: project report links preserve the effective date range, filters, units and typed settings', () => {
  for (const input of [
    fallback,
    { ...fallback, report: 'BURNDOWN', unit: 'POINTS', filters: { jql: 'summary ~ "Заказ #1 & 2"' } },
    {
      ...fallback,
      report: 'CUSTOM',
      unit: undefined,
      settings: { metric: 'COUNT', group_fields: ['TYPE', 'STATUS'], period: 'ALL' },
    },
    { ...fallback, report: 'DELIVERY', unit: undefined, settings: { service: 'web', environment: 'test' } },
  ] satisfies ReportQuery[]) {
    const next = projectReport(new URLSearchParams(reportParams(input).toString()), fallback, true)
    assert.deepEqual(next, JSON.parse(JSON.stringify(input)))
  }
  assert.deepEqual(projectReport(new URLSearchParams(), fallback, false), fallback)
})

test('B2-03 P5-01: reject invalid report URLs, wrong source, unavailable group and disabled delivery', () => {
  const invalid = [
    { source_id: fallback.source_id },
    { source_type: 'BOARD' },
    { run_id: '1' },
    { report: 'VELOCITY' },
    { timezone: '+05:00' },
    { timezone: 'Missing/Place' },
    { from: 'not a date' },
    { from: '2000-01-01' },
    { report: 'QUEUE', settings: '{"metric":"COUNT"}' },
    { report: 'CUSTOM', settings: '{"environment":"prod"}' },
    {
      report: 'EPIC',
      settings: JSON.stringify({ epic_id: fallback.source_id, release_id: fallback.source_id }),
    },
    { from: '2027-02-28' },
    { from: '2027-02-29' },
    { unit: 'MONEY' },
    { report: 'CUSTOM', unit: 'COUNT' },
    { report: 'EPIC' },
    { report: 'DELIVERY', settings: '{"service":"web","environment":"prod"}' },
    { report: 'DELIVERY', jql: 'status = DONE' },
    { report: 'RELEASE', settings: '{"release_id":"no"}' },
    { report: 'CUSTOM', settings: '{' },
    { settings: '{"unknown":true}' },
    { settings: 'x'.repeat(4097) },
    { report: 'CUSTOM', settings: '{"group_fields":["TYPE","TYPE"]}' },
  ] as Record<string, string>[]
  for (const entry of invalid) assert.equal(projectReport(new URLSearchParams(entry), fallback, false), null)
  assert.equal(projectReport(new URLSearchParams('report=QUEUE&report=CUSTOM'), fallback, true), null)
})

test('P5-01 B2-05: allow the server date boundary and keep the draft when an endpoint is missing', () => {
  const start = '2016-01-01'
  for (const days of [0, 1, 3659, 3660, 3661]) {
    const end = new Date(Date.parse(start) + days * 86400000).toISOString().slice(0, 10)
    assert.equal(validReportDates(start, end), days <= 3660)
  }
  assert.equal(validReportDates(start, ''), false)
  assert.equal(validReportDates('2027-02-01', '2027-01-30'), false)
})
