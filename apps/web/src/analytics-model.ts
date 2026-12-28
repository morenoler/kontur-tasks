import { Temporal } from '@js-temporal/polyfill'
import type {
  FlowResult,
  GroupField,
  Metric,
  ReportSettings,
} from '../../../packages/contracts/src/analytics.js'
import type {
  Dashboard,
  DashboardWidget,
  DashboardUpdate,
} from '../../../packages/contracts/src/dashboards.js'
import type { ReportQuery } from '../../../packages/contracts/src/reports.js'
import { splitOrder } from './search-model.js'

export type ReportKind = ReportQuery['report']
export const fields = [
  'STATUS',
  'TYPE',
  'PRIORITY',
  'ASSIGNEE',
  'REPORTER',
  'PROJECT',
  'LABEL',
  'COMPONENT',
  'FIX',
  'CREATED',
  'UPDATED',
  'DUE',
] as const satisfies readonly GroupField[]
export const metrics = [
  'COUNT',
  'SUM_POINTS',
  'SUM_REMAINING',
  'SUM_ORIGINAL',
] as const satisfies readonly Metric[]
export const widgetTypes = [
  'NUMBER',
  'TABLE',
  'ACTIVITY',
  'BAR',
  'LINE',
  'PIE',
  'MATRIX',
] as const satisfies readonly DashboardWidget['type'][]
export const layouts = ['PRIVATE', 'SHARED', 'PROJECT'] as const satisfies readonly Dashboard['visibility'][]
export type Shape = DashboardWidget['type']
export type Layout = NonNullable<DashboardUpdate['widgets']>
export type Slot = Layout[number]

export function reportKinds(source: ReportQuery['source_type'], velocity = false) {
  const kinds: ReportKind[] = ['BURNUP', 'BURNDOWN']
  if (source === 'SPRINT') return ['SPRINT', ...kinds, 'VELOCITY'] satisfies ReportKind[]
  if (source === 'BOARD') {
    if (velocity) kinds.push('VELOCITY')
    kinds.push('CONTROL', 'FLOW')
  }
  if (source === 'PROJECT') kinds.push('EPIC', 'RELEASE', 'DELIVERY')
  kinds.push('QUEUE', 'CUSTOM')
  return kinds
}
export function defaultsFor(kind: ReportKind): ReportSettings | undefined {
  if (kind === 'CUSTOM') return { metric: 'COUNT', group_fields: ['STATUS'], period: 'ALL' }
  return undefined
}
export function readyToQuery(kind: ReportKind, settings?: ReportSettings) {
  switch (kind) {
    case 'DELIVERY':
      return !!settings?.service?.trim() && !!settings.environment?.trim()
    case 'CONTROL':
      return !!settings?.column_ids?.length
    case 'EPIC':
      return !!settings?.epic_id
    case 'RELEASE':
      return !!settings?.release_id
    case 'CUSTOM': {
      const groups = settings?.group_fields ?? []
      return new Set(groups).size === groups.length
    }
    default:
      return true
  }
}
export function groupingFor(type: Shape, current: GroupField[]): GroupField[] {
  const first = current[0] ?? 'STATUS'
  switch (type) {
    case 'MATRIX':
      return [
        first,
        current[1] && current[1] !== first ? current[1] : first === 'STATUS' ? 'ASSIGNEE' : 'STATUS',
      ]
    case 'PIE':
    case 'BAR':
    case 'LINE':
      return [first]
    default:
      return []
  }
}

// Preserve both expressions and a single outer order clause. A per-tab sort wins.
export function combineFilter(saved: string | undefined, temporary: string) {
  const first = saved?.trim(),
    second = temporary.trim()
  if (!first || !second) return first || second || undefined
  const a = splitOrder(first),
    b = splitOrder(second)
  const order = b.order || a.order
  return '(' + a.expression + ') AND (' + b.expression + ')' + (order ? ' ORDER BY ' + order : '')
}
export function buildWidgetQuery(
  widget: DashboardWidget,
  temporary: string,
  timezone: string,
  today: string,
): ReportQuery {
  const { source_type, source_id, metric, period, group_fields, overdue, days, filter_jql } = widget
  const from = Temporal.PlainDate.from(today)
    .subtract({ days: days - 1 })
    .toString()
  const jql = combineFilter(filter_jql, temporary)
  return {
    report: 'CUSTOM',
    source_type,
    source_id,
    from,
    to: today,
    timezone,
    settings: { metric, period, group_fields, ...(overdue ? { overdue: true } : {}) },
    ...(jql ? { filters: { jql } } : {}),
  }
}
export function widgetLayout(widgets: Dashboard['widgets']): Layout {
  return widgets.map((w) => {
    if ('restricted' in w) return w
    const { id: serverId, ...values } = w
    void serverId
    return values
  })
}
export function moveWidget<T>(items: T[], index: number, delta: number) {
  const destination = index + delta
  if (index < 0 || index >= items.length || destination < 0 || destination >= items.length || !delta)
    return items
  const copy = items.slice()
  copy.splice(destination, 0, copy.splice(index, 1)[0]!)
  return copy
}
export function flowBands(days: FlowResult['days']) {
  const sums = days.map(() => 0)
  return (days[0]?.counts ?? []).map((_, column) =>
    days.map((day, i) => (sums[i] = sums[i]! + (day.counts[column] ?? 0))),
  )
}
export function summarySeries(total: number, limit: number) {
  if (total <= 0 || limit <= 0) return []
  const count = Math.min(total, limit)
  if (count === 1) return [0]
  return Array.from({ length: count }, (_, i) => Math.round((i * (total - 1)) / (count - 1)))
}
export function widgetDraft(projectId?: string): DashboardWidget {
  return {
    title: '',
    type: 'NUMBER',
    source_type: 'PROJECT',
    source_id: projectId ?? '',
    metric: 'COUNT',
    period: 'ALL',
    days: 30,
    group_fields: [],
    width: 6,
    height: 2,
  }
}
