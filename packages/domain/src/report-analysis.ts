import { Temporal } from '@js-temporal/polyfill'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ReportQuery, ReportSeries } from '../../contracts/src/reports.js'
import type { Analysis } from '../../contracts/src/analytics.js'
import type { Context } from './context.js'
import { issueVisible } from './permissions.js'
import { invalid, Problem } from './errors.js'
import type { ReportScope } from './report-source.js'
import type { Period } from './report-series.js'
import { selectionChanges } from './report-timelines.js'
import { queueReport, controlChart, cumulativeFlow, type Observation, type Column } from './report-flow.js'
import { forecast } from './report-forecast.js'
import { measureDelivery } from './development-read.js'
import { customReport } from './report-custom.js'

type Advanced = {
  series?: ReportSeries
  analysis: Analysis
  items: { issue_id: string; segment: string }[]
  events: number
}

export async function forecastTarget(
  tx: Tx,
  ctx: Context,
  q: Pick<ReportQuery, 'report' | 'source_id' | 'settings'>,
) {
  const { settings, source_id } = q
  if (q.report === 'EPIC') {
    if (!settings?.epic_id) invalid('settings.epic_id', 'REQUIRED')
    const row = await tx
      .selectFrom('issues as i')
      .innerJoin('issue_types as it', 'it.id', 'i.type_id')
      .select(['i.id', 'i.summary as name', 'i.created_at'])
      .where(issueVisible(ctx))
      .where('i.project_id', '=', source_id)
      .where('it.level', '=', 1)
      .where('i.id', '=', settings.epic_id)
      .executeTakeFirst()
    if (!row) throw new Problem('NOT_FOUND')
    return row
  }
  if (!settings?.release_id) invalid('settings.release_id', 'REQUIRED')
  const row = await tx
    .selectFrom('releases')
    .select(['id', 'name', 'created_at'])
    .where('project_id', '=', source_id)
    .where('id', '=', settings.release_id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return row
}

async function observations(tx: Tx, ctx: Context, q: ReportQuery, scope: ReportScope, p: Period) {
  const field = scope.unit === 'SECONDS' ? 'original_seconds' : 'points'
  const target = q.report === 'EPIC' ? q.settings?.epic_id : q.settings?.release_id
  const membership =
    q.report === 'EPIC'
      ? sql`case when c.after_data ? 'parent_id' then coalesce((c.after_data->>'parent_id')=${target}::text,false) end`
      : q.report === 'RELEASE'
        ? sql`case when c.after_data ? 'fix_ids' then coalesce((c.after_data->'fix_ids') ? ${target}::text,false) end`
        : sql`null::boolean`
  // Never select free text or arbitrary field payloads for a numeric report.
  const rows = await selectionChanges(tx, ctx, scope, p, q.report)
    .select([
      'c.issue_id',
      'c.occurred_at',
      'st.category',
      sql<string | null>`c.after_data->>'status_id'`.as('status'),
      sql<boolean>`c.after_data ? ${field}::text`.as('measured'),
      sql<number | null>`(c.after_data->>${field}::text)::float8`.as('estimate'),
      sql<boolean>`c.after_data ? 'assignee_id'`.as('assigned'),
      sql<string | null>`c.after_data->>'assignee_id'`.as('assignee'),
      sql<boolean>`c.after_data ? 'remaining_seconds'`.as('changed'),
      sql<number | null>`(c.after_data->>'remaining_seconds')::float8`.as('remaining'),
      sql<boolean | null>`${membership}`.as('member'),
    ])
    .orderBy('c.occurred_at')
    .orderBy('c.issue_id')
    .orderBy('c.issue_version')
    .execute()
  return rows.map((r): Observation => ({
    issue_id: r.issue_id,
    at: r.occurred_at,
    ...(r.status && { status_id: r.status, done: r.category === 'DONE' }),
    ...(r.measured && { estimate: r.estimate }),
    ...(r.assigned && { assignee_id: r.assignee }),
    ...(r.changed && { remaining_seconds: r.remaining }),
    ...(r.member !== null && { member: r.member }),
  }))
}

async function boardColumns(tx: Tx, board: string) {
  const rows = await tx
    .selectFrom('board_columns as b')
    .leftJoin('board_column_statuses as m', 'm.column_id', 'b.id')
    .select(['b.id', 'b.name', 'm.status_id'])
    .where('b.board_id', '=', board)
    .orderBy('b.position')
    .execute()
  const columns = new Map<string, Column>()
  for (const row of rows) {
    const c = columns.get(row.id) ?? { id: row.id, name: row.name, statuses: [] }
    if (row.status_id) c.statuses.push(row.status_id)
    columns.set(c.id, c)
  }
  return [...columns.values()]
}
async function workload(tx: Tx, ctx: Context, p: Period, changes: Observation[], ids: string[]) {
  const logs = await tx
    .selectFrom('worklogs as w')
    .innerJoin('issues as i', 'i.id', 'w.issue_id')
    .where(issueVisible(ctx))
    .where(sql<boolean>`i.id=any(${ids}::uuid[])`)
    .where('w.deleted_at', 'is', null)
    .where('w.started_at', '>=', new Date(p.from))
    .where('w.started_at', '<', new Date(p.endExclusive))
    .select(['w.author_id', sql<number>`sum(w.seconds)::float8`.as('seconds')])
    .groupBy('w.author_id')
    .execute()
  const people = [
    ...new Set([
      ...logs.map((l) => l.author_id),
      ...changes.flatMap((c) => (c.assignee_id ? [c.assignee_id] : [])),
    ]),
  ]
  const users = await tx
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select(['u.id', 'u.name'])
    .where(sql<boolean>`m.user_id=any(${people}::uuid[])`)
    .execute()
  return queueReport(changes, p, logs, new Map(users.map((u) => [u.id, u.name])))
}
export async function analyse(
  tx: Tx,
  ctx: Context,
  q: ReportQuery,
  scope: ReportScope,
  p: Period,
): Promise<Advanced | undefined> {
  const { report, source_id, settings } = q
  if (['SPRINT', 'VELOCITY', 'BURNUP', 'BURNDOWN'].includes(report)) return
  if (report === 'DELIVERY') {
    if (!settings?.service || !settings.environment) invalid('settings', 'SERVICE_AND_ENVIRONMENT_REQUIRED')
    const to = Temporal.PlainDate.from(q.to).add({ days: 1 }).toString()
    const delivery = await measureDelivery(tx, { ...ctx, timezone: q.timezone }, source_id, {
      service: settings.service,
      environment: settings.environment,
      from: q.from,
      to,
    })
    return { analysis: { delivery }, events: 0, items: [] }
  }
  if (report === 'CUSTOM') return customReport(tx, ctx, scope, p, q)
  const changes = await observations(tx, ctx, q, scope, p)
  const events = changes.length
  if (report === 'EPIC' || report === 'RELEASE') {
    const target = await forecastTarget(tx, ctx, q)
    const result = forecast(changes, p, target, scope.unit)
    return { analysis: { forecast: result.forecast }, events, items: result.items, series: result.series }
  }
  const ids = [...new Set(changes.map((c) => c.issue_id))]
  const items = ids.map((issue_id) => ({ issue_id, segment: 'ALL' }))
  if (report === 'QUEUE') {
    const queue = await workload(tx, ctx, p, changes, ids)
    for (const item of queue.items) items.push({ issue_id: item.issue_id, segment: item.state })
    return { events, analysis: { queue }, items }
  }
  const columns = await boardColumns(tx, source_id)
  if (report === 'FLOW') return { analysis: { flow: cumulativeFlow(changes, p, columns) }, events, items }
  const selected = columns.filter((c) => settings?.column_ids?.includes(c.id))
  if (!selected.length || selected.length !== settings?.column_ids?.length)
    invalid('settings.column_ids', 'COLUMN_REQUIRED')
  const control = controlChart(changes, p, new Set(selected.flatMap((c) => c.statuses)))
  for (const item of control.items) items.push({ issue_id: item.issue_id, segment: 'CONTROL' })
  return { analysis: { control }, events, items }
}
