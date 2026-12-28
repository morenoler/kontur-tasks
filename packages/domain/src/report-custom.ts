import { sql, type RawBuilder } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ReportQuery } from '../../contracts/src/reports.js'
import type { CustomResult, GroupField, Metric, ReportSettings } from '../../contracts/src/analytics.js'
import type { Context } from './context.js'
import type { ReportScope } from './report-source.js'
import type { Period } from './report-series.js'
import { dateAt } from './time.js'
import { issueVisible } from './permissions.js'
import { invalid } from './errors.js'

type Values = Array<string | null>
type Entry = { id: string; amount: number; axes: Values[] }
type Member = { issue_id: string; segment: string }

function customSet(tx: Tx, ctx: Context, scope: ReportScope, period: Period, settings: ReportSettings) {
  let query = tx
    .selectFrom('issues as i')
    .innerJoin('issue_types as it', 'it.id', 'i.type_id')
    .innerJoin('statuses as s', 's.id', 'i.status_id')
    .innerJoin('issue_changes as c', (j) =>
      j.onRef('c.issue_id', '=', 'i.id').onRef('c.issue_version', '=', 'i.version'),
    )
    .where(issueVisible(ctx))
    .where(scope.contains)
  if (settings.overdue) {
    const day = dateAt(new Date(period.endExclusive - 1).toISOString(), period.timezone)
    query = query.where('i.due_date', '<', day).where('s.category', '!=', 'DONE')
  }
  if (settings.period === 'CREATED' || settings.period === 'UPDATED') {
    const field = settings.period === 'CREATED' ? 'i.created_at' : 'i.updated_at'
    query = query.where(field, '>=', new Date(period.from)).where(field, '<', new Date(period.endExclusive))
  }
  return query
}
export function customSnapshot(tx: Tx, ctx: Context, scope: ReportScope, period: Period, query: ReportQuery) {
  const source = customSet(tx, ctx, scope, period, query.settings ?? {}).select('c.id')
  return sql<string[]>`array(select id from ${source.as('selection')})`
}

// Labels remain display data. Drill-down keys are generated separately so a
// user-supplied label can never become part of the cursor or the SQL itself.
export function grouped(entries: Entry[], settings: ReportSettings) {
  const metric = settings.metric ?? 'COUNT',
    group_fields = settings.group_fields ?? [],
    period = settings.period ?? 'ALL'
  const factor = metric === 'SUM_POINTS' ? 100 : 1
  const buckets = new Map<string, CustomResult['segments'][number]>()
  const items: Member[] = []
  let total = 0
  const multivalued = group_fields.some((f) => ['LABEL', 'COMPONENT', 'FIX'].includes(f))
  for (const row of entries) {
    const value = Math.round(row.amount * factor)
    total += value
    items.push({ issue_id: row.id, segment: 'ALL' })
    if (!group_fields.length) continue
    let coordinates: Values[] = [[]]
    for (const axis of row.axes) {
      const unique = [...new Set(axis.length ? axis : [null])]
      if (coordinates.length * unique.length > 10000) invalid('group_fields', 'TOO_MANY_SEGMENTS')
      coordinates = coordinates.flatMap((pair) => unique.map((label) => [...pair, label]))
    }
    for (const labels of coordinates) {
      const key = JSON.stringify(labels)
      const bucket = buckets.get(key) ?? { segment: 'G' + buckets.size, labels, count: 0, value: 0 }
      bucket.value += value
      bucket.count++
      buckets.set(key, bucket)
      if (buckets.size > 10000 || items.length >= 1000000) invalid('group_fields', 'TOO_MANY_SEGMENTS')
      items.push({ issue_id: row.id, segment: bucket.segment })
    }
  }
  const segments = [...buckets.values()].map((g) => ({ ...g, value: g.value / factor }))
  segments.sort((a, b) => JSON.stringify(a.labels).localeCompare(JSON.stringify(b.labels)))
  return {
    items,
    custom: {
      metric,
      group_fields,
      period,
      multivalued,
      count: entries.length,
      total: total / factor,
      segments,
    },
  }
}
const metrics: Record<Metric, RawBuilder<unknown>> = {
  COUNT: sql`1`,
  SUM_POINTS: sql`i.points`,
  SUM_ORIGINAL: sql`i.original_seconds`,
  SUM_REMAINING: sql`i.remaining_seconds`,
}
function grouping(field: GroupField, zone: string) {
  switch (field) {
    case 'LABEL':
      return sql`array(select v.label from public.issue_labels v where v.issue_id=i.id order by v.label)`
    case 'COMPONENT':
      return sql`array(select v.name from public.issue_components x join public.components v on v.id=x.component_id where x.issue_id=i.id order by v.name)`
    case 'FIX':
      return sql`array(select v.name from public.issue_releases x join public.releases v on v.id=x.release_id where x.issue_id=i.id and x.kind='FIX' and v.deleted_at is null order by v.name)`
    case 'PROJECT':
      return sql`array[p.key]`
    case 'STATUS':
      return sql`array[s.name]`
    case 'TYPE':
      return sql`array[it.name]`
    case 'PRIORITY':
      return sql`array[pr.name]`
    case 'ASSIGNEE':
      return sql`array[assignee.name]`
    case 'REPORTER':
      return sql`array[reporter.name]`
    case 'CREATED':
      return sql`array[to_char(i.created_at at time zone ${zone},'YYYY-MM-DD')]`
    case 'UPDATED':
      return sql`array[to_char(i.updated_at at time zone ${zone},'YYYY-MM-DD')]`
    case 'DUE':
      return sql`array[to_char(i.due_date,'YYYY-MM-DD')]`
  }
}

export async function customReport(tx: Tx, ctx: Context, scope: ReportScope, p: Period, input: ReportQuery) {
  const settings = input.settings ?? {}
  const fields = (settings.group_fields ?? []).map((field) => grouping(field, p.timezone))
  const measure = metrics[settings.metric ?? 'COUNT']
  const axes = fields.length
    ? sql<Values[]>`jsonb_build_array(${sql.join(fields)})`
    : sql<Values[]>`'[]'::jsonb`
  const rows = await customSet(tx, ctx, scope, p, settings)
    .innerJoin('projects as p', 'p.id', 'i.project_id')
    .innerJoin('priorities as pr', 'pr.id', 'i.priority_id')
    .innerJoin('users as reporter', 'reporter.id', 'i.reporter_id')
    .leftJoin('users as assignee', 'assignee.id', 'i.assignee_id')
    .select(['i.id', sql<number>`coalesce(${measure},0)::float8`.as('amount'), axes.as('axes')])
    .orderBy('i.id')
    .execute()
  const { items, custom } = grouped(rows, settings)
  const activity = await tx
    .selectFrom('issue_changes as h')
    .innerJoin('issues as i', 'i.id', 'h.issue_id')
    .where(issueVisible(ctx))
    .where(sql<boolean>`i.id=any(${rows.map((r) => r.id)}::uuid[])`)
    .where('h.occurred_at', '>=', new Date(p.from))
    .where('h.occurred_at', '<', new Date(p.endExclusive))
    .select(['i.id', 'i.key', 'i.summary', 'h.occurred_at', 'h.kind'])
    .orderBy('h.occurred_at', 'desc')
    .orderBy('h.issue_version', 'desc')
    .orderBy('i.id')
    .limit(25)
    .execute()
  const recent = activity.map(({ occurred_at, ...row }) => ({ ...row, at: occurred_at.toISOString() }))
  return { items, events: rows.length, analysis: { custom: { ...custom, recent } } }
}
