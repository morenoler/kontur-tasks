import { analysis, reportSettings } from './analytics.js'
import { z } from 'zod'
import {
  id,
  dateTime,
  tenant,
  pageOf,
  pageQuery,
  errorCase,
  exampleId as uid,
  type Operation,
} from './base.js'
import { issueRef } from './issues.js'
import { accepted } from './jobs.js'

// This is the distance between the first and last dates, not an inclusive day count.
export const maxReportDays = 3660
const unit = z.enum(['POINTS', 'SECONDS', 'COUNT'])
const filters = z.strictObject({
  quick_filter_ids: z.array(id).max(24).optional(),
  jql: z.string().trim().min(1).max(8192).optional(),
})
const settings = reportSettings
export const reportQuery = z.strictObject({
  report: z.enum([
    'SPRINT',
    'VELOCITY',
    'BURNUP',
    'BURNDOWN',
    'CONTROL',
    'FLOW',
    'EPIC',
    'RELEASE',
    'QUEUE',
    'DELIVERY',
    'CUSTOM',
  ]),
  source_type: z.enum(['SPRINT', 'PROJECT', 'FILTER', 'BOARD']),
  source_id: id,
  from: z.iso.date(),
  to: z.iso.date(),
  timezone: z.string().trim().min(1).max(80),
  unit: unit.optional(),
  filters: filters.optional(),
  settings: settings.optional(),
})
const amount = z.number().nonnegative()
const count = z.int().nonnegative()
const totals = z.strictObject({ scope: amount, done: amount, remaining: amount, unestimated: count, count })
const point = totals.extend({
  phase: z.enum(['START', 'DAY', 'FINISH', 'CURRENT']),
  at: dateTime,
  date: z.iso.date(),
})
const marker = z.strictObject({
  kind: z.enum(['JOIN', 'LEAVE', 'REESTIMATE']),
  at: dateTime,
  issue_id: id,
  before: amount.nullable(),
  after: amount.nullable(),
})
const series = z.strictObject({
  id,
  name: z.string(),
  unit,
  plan: amount.nullable(),
  actual: amount.nullable(),
  totals,
  points: z.array(point),
  markers: z.array(marker),
  counts: z.strictObject({ DONE: count, REMAINING: count, REMOVED: count }),
})
const response = reportQuery.omit({ unit: true }).extend({
  run_id: id,
  as_of: dateTime,
  expires_at: dateTime,
  source_name: z.string(),
  basis: z.enum(['SPRINT_EVENTS', 'CURRENT_SELECTION']),
  series: z.array(series),
  totals: totals.nullable(),
  warnings: z.array(z.string()),
  analysis: analysis.optional(),
})
const segment = z.enum(['DONE', 'REMAINING', 'REMOVED'])
const items = pageQuery.extend({
  segment: z.union([segment, z.string().regex(/^(?:ALL|OPEN|RESOLVED|CONTROL|G[0-9]{1,6})$/)]),
  series_id: id.optional(),
})
export type ReportQuery = z.infer<typeof reportQuery>
export type ReportResponse = z.infer<typeof response>
export type ReportPoint = z.infer<typeof point>
export type ReportSeries = z.infer<typeof series>
export type ReportItems = z.infer<typeof items>
export type ReportTotals = z.infer<typeof totals>
export type ReportSegment = z.infer<typeof segment>
const sample = {
  report: 'BURNDOWN',
  source_type: 'SPRINT',
  source_id: uid,
  from: '2027-02-01',
  to: '2027-02-14',
  timezone: 'UTC',
}
const summary = { count: 1, scope: 3, done: 0, remaining: 3, unestimated: 0 }
const as_of = '2027-02-02T09:00:00Z'
export const reportOperations: Operation[] = [
  {
    id: 'report.query',
    method: 'POST',
    scope: 'project',
    read: true,
    path: tenant + '/reports/query',
    summary: 'Рассчитать отчёт по доступным задачам. Для фонового задания нужен Idempotency-Key',
    errors: [409],
    request: reportQuery,
    accepted,
    response,
    examples: [
      {
        body: sample,
        result: {
          ...sample,
          source_name: 'Февраль',
          run_id: uid,
          as_of,
          expires_at: '2027-02-02T09:15:00Z',
          basis: 'SPRINT_EVENTS',
          warnings: [],
          totals: summary,
          series: [
            {
              id: uid,
              name: 'Февраль',
              unit: 'POINTS',
              plan: 3,
              actual: null,
              totals: summary,
              counts: { DONE: 0, REMAINING: 1, REMOVED: 0 },
              markers: [],
              points: [{ ...summary, phase: 'START', date: '2027-02-02', at: as_of }],
            },
          ],
        },
      },
      errorCase(404, 'NOT_FOUND'),
    ],
  },
  {
    id: 'report.result',
    method: 'GET',
    scope: 'project',
    path: tenant + '/jobs/{id}/report',
    summary: 'Открыть рассчитанный отчёт с повторной проверкой прав',
    response,
    errors: [409, 410],
    examples: [
      {
        result: {
          ...sample,
          source_name: 'Февраль',
          run_id: uid,
          as_of,
          expires_at: '2027-02-02T09:15:00Z',
          basis: 'SPRINT_EVENTS',
          warnings: ['EMPTY_PERIOD'],
          totals: null,
          series: [],
        },
      },
      errorCase(410, 'LINK_EXPIRED'),
    ],
  },
  {
    id: 'report.items',
    method: 'GET',
    scope: 'project',
    path: tenant + '/reports/runs/{id}/items',
    summary: 'Открыть задачи сегмента с проверкой доступности расчёта',
    errors: [410],
    query: items,
    response: pageOf(issueRef),
    examples: [
      { query: { segment: 'DONE' }, result: { data: [], has_more: false, next_cursor: null } },
      errorCase(410, 'LINK_EXPIRED'),
    ],
  },
]
