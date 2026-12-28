import { z } from 'zod'
import { id, dateTime } from './base.js'
import { deliveryMetrics } from './development.js'
import { issueRef } from './issues.js'

const count = z.int().nonnegative()
const duration = z.number().nonnegative()
const day = z.iso.date()
export const metric = z.enum(['COUNT', 'SUM_POINTS', 'SUM_REMAINING', 'SUM_ORIGINAL'])
export const grouping = z.enum([
  'PROJECT',
  'STATUS',
  'TYPE',
  'PRIORITY',
  'ASSIGNEE',
  'REPORTER',
  'LABEL',
  'COMPONENT',
  'FIX',
  'CREATED',
  'UPDATED',
  'DUE',
])
export const groups = z
  .array(grouping)
  .max(2)
  .refine((v) => new Set(v).size === v.length)
export const periodKind = z.enum(['ALL', 'CREATED', 'UPDATED'])
export const reportSettings = z.strictObject({
  show_markers: z.boolean().optional(),
  show_unestimated: z.boolean().optional(),
  column_ids: z
    .array(id)
    .min(1)
    .max(100)
    .refine((v) => new Set(v).size === v.length)
    .optional(),
  epic_id: id.optional(),
  release_id: id.optional(),
  service: z.string().trim().min(1).max(255).optional(),
  environment: z.string().trim().min(1).max(255).optional(),
  metric: metric.optional(),
  group_fields: groups.optional(),
  period: periodKind.optional(),
  overdue: z.boolean().optional(),
})
const stats = z.strictObject({
  count,
  mean_seconds: duration.nullable(),
  median_seconds: duration.nullable(),
  p95_seconds: duration.nullable(),
})
const control = stats.extend({
  items: z.array(z.strictObject({ issue_id: id, exit_at: dateTime, seconds: duration })),
})
const flow = z.strictObject({
  columns: z.array(z.strictObject({ id: id.nullable(), name: z.string() })),
  days: z.array(z.strictObject({ date: day, counts: z.array(count) })),
})
const forecast = z.strictObject({
  weeks: z.array(z.strictObject({ start: day, amount: duration })).length(4),
  median: duration,
  remaining: duration,
  remaining_weeks: count.nullable(),
  reason: z.enum(['SHORT_HISTORY', 'UNKNOWN_ESTIMATES', 'NO_THROUGHPUT']).nullable(),
})
const queue = z.strictObject({
  days: z.array(z.strictObject({ date: day, created: count, completed: count })),
  open: stats,
  resolved: stats,
  items: z.array(z.strictObject({ issue_id: id, state: z.enum(['OPEN', 'RESOLVED']), seconds: duration })),
  workload: z.array(
    z.strictObject({
      user_id: id.nullable(),
      name: z.string().nullable(),
      count,
      remaining_seconds: duration,
      logged_seconds: duration,
    }),
  ),
})
const bucket = z.strictObject({
  segment: z.string(),
  labels: z.array(z.string().nullable()),
  value: z.number(),
  count,
})
const custom = z.strictObject({
  metric,
  group_fields: groups,
  period: periodKind,
  total: z.number(),
  count,
  multivalued: z.boolean(),
  segments: z.array(bucket),
  recent: z.array(issueRef.extend({ at: dateTime, kind: z.string() })),
})
export const analysis = z.strictObject({
  control: control.optional(),
  flow: flow.optional(),
  forecast: forecast.optional(),
  queue: queue.optional(),
  delivery: deliveryMetrics.optional(),
  custom: custom.optional(),
})
export type Analysis = z.infer<typeof analysis>
export type ControlResult = z.infer<typeof control>
export type FlowResult = z.infer<typeof flow>
export type ForecastResult = z.infer<typeof forecast>
export type QueueResult = z.infer<typeof queue>
export type CustomResult = z.infer<typeof custom>
export type ReportSettings = z.infer<typeof reportSettings>
export type GroupField = z.infer<typeof grouping>
export type Metric = z.infer<typeof metric>
