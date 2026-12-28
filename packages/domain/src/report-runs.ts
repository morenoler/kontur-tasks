import { analyse, forecastTarget } from './report-analysis.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import {
  reportQuery,
  type ReportItems,
  type ReportQuery,
  type ReportResponse,
} from '../../contracts/src/reports.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { paging } from './members.js'
import { issueVisible } from './permissions.js'
import { reportPeriod, replay, type Period } from './report-series.js'
import { sourceAccess, scopeReport, type ReportScope } from './report-source.js'
import { historyIds, selectionTimeline, sprintTimelines } from './report-timelines.js'
import type { StoredJob } from '../../db/src/jobs-schema.js'
import type { Accepted } from '../../contracts/src/jobs.js'
import { enqueue, ownJob } from './job-store.js'

const instantLimit = 500
const lifetime = 15 * 60_000

function snapshot(runId: string, historical: boolean) {
  const column = sql.ref(historical ? 'e.id' : 'c.id')
  return sql<boolean>`${column} in (select unnest(event_ids) from public.report_runs where id=${runId}::uuid)`
}

export async function queryReport(
  tx: Tx,
  ctx: Context,
  input: ReportQuery,
): Promise<ReportResponse | Accepted> {
  const asOf = new Date()
  const period = reportPeriod(input, asOf)
  const scope = await scopeReport(tx, ctx, input, asOf.toISOString())
  const { source_type, source_id, report, from, to, timezone } = input
  const target = report === 'EPIC' || report === 'RELEASE' ? await forecastTarget(tx, ctx, input) : undefined
  const run = await tx
    .insertInto('report_runs')
    .values({
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      source_type,
      source_id,
      snapshot_at: asOf,
      expires_at: new Date(asOf.getTime() + lifetime),
      permission_revision: ctx.access_revision,
      parameters: { report, from, to, timezone, unit: input.unit, target_id: target?.id },
      event_ids: source_type === 'SPRINT' ? null : historyIds(tx, ctx, input, scope, period),
    })
    .returning(['id', 'expires_at'])
    .returning(sql<number>`coalesce(cardinality(event_ids),0)`.as('events'))
    .executeTakeFirstOrThrow()
  if (run.events > instantLimit) {
    await tx
      .updateTable('report_runs')
      .set({ parameters: { input, unit: scope.unit }, version: '2' })
      .where('id', '=', run.id)
      .execute()
    return enqueue(tx, ctx, 'REPORT', { run_id: run.id }, [])
  }
  const single = source_type === 'SPRINT'
  const result = await calculate(
    tx,
    ctx,
    input,
    single ? scope : { ...scope, contains: snapshot(run.id, scope.historical) },
    run,
    asOf,
    period,
    single ? undefined : run.events,
  )
  if (source_type !== 'SPRINT')
    await tx
      .updateTable('report_runs')
      .set({ event_ids: null, version: '2' })
      .where('id', '=', run.id)
      .execute()
  return result
}

async function calculate(
  tx: Tx,
  ctx: Context,
  input: ReportQuery,
  scope: ReportScope,
  run: { id: string; expires_at: Date },
  asOf: Date,
  period: Period,
  expected?: number,
): Promise<ReportResponse> {
  const as_of = asOf.toISOString()
  const { expires_at } = run
  const advanced = await analyse(tx, ctx, input, scope, period)
  const streams = advanced
    ? []
    : scope.historical
      ? await sprintTimelines(tx, ctx, input, scope, period)
      : [await selectionTimeline(tx, ctx, input, scope, period)]
  if (
    expected !== undefined &&
    (advanced?.events ?? streams.reduce((n, stream) => n + stream.changes.length, 0)) !== expected
  )
    throw new Problem('LINK_EXPIRED')
  const calculated = advanced ? [advanced] : streams.map((s) => replay(s, period))
  const series = calculated.flatMap((s) => (s.series ? [s.series] : []))
  const { source_type, source_id, report, from, to, timezone, filters, settings } = input
  for (const item of calculated) {
    if (!item.items.length) continue
    await sql`insert into public.report_run_items(tenant_id, run_id, series_id, issue_id, segment)
      select ${ctx.tenant_id}::uuid,${run.id}::uuid,${item.series?.id ?? source_id}::uuid,record.issue_id,record.segment
      from jsonb_to_recordset(${JSON.stringify(item.items)}::jsonb) as record(issue_id uuid,segment text)`.execute(
      tx,
    )
  }
  const warnings: string[] = []
  if (!series.length && !advanced) warnings.push('EMPTY_PERIOD')
  if (advanced?.analysis.custom?.multivalued) warnings.push('MULTIVALUED')
  if (series.some((s) => s.totals.unestimated)) warnings.push('UNESTIMATED')
  if (new Set(series.map((s) => s.unit)).size > 1) warnings.push('MIXED_UNITS')
  return {
    run_id: run.id,
    report,
    as_of,
    expires_at: expires_at.toISOString(),
    from,
    to,
    timezone,
    source_type,
    source_id,
    source_name: scope.name,
    basis: scope.historical ? 'SPRINT_EVENTS' : 'CURRENT_SELECTION',
    filters,
    settings,
    series,
    ...(advanced && { analysis: advanced.analysis }),
    totals: series.length === 1 ? series[0]!.totals : null,
    warnings,
  }
}

// A heavy calculation is one atomic job. Its input is kept only in the
// short-lived run, never in job status, notification payloads or audit fields.
export async function prepareReport(tx: Tx, ctx: Context, job: StoredJob) {
  const run = await tx
    .selectFrom('report_runs')
    .select(['id', 'parameters', 'source_type', 'source_id', 'snapshot_at', 'expires_at'])
    .select(sql<number>`cardinality(event_ids)`.as('events'))
    .where('id', '=', String(job.parameters.run_id))
    .where('actor_id', '=', ctx.user_id)
    .forUpdate()
    .executeTakeFirst()
  if (!run || !run.events || run.expires_at.getTime() <= Date.now()) throw new Problem('LINK_EXPIRED')
  const input = reportQuery.parse(run.parameters.input)
  const { name } = await sourceAccess(tx, ctx, { ...run, report: input.report })
  const historical = input.report === 'VELOCITY'
  const scope: ReportScope = {
    name,
    historical,
    unit: run.parameters.unit as ReportScope['unit'],
    contains: snapshot(run.id, historical),
  }
  const expires_at = new Date(Date.now() + lifetime)
  const result = await calculate(
    tx,
    ctx,
    input,
    scope,
    { id: run.id, expires_at },
    run.snapshot_at,
    reportPeriod(input, run.snapshot_at),
    run.events,
  )
  const stored = await tx
    .selectFrom('report_run_items')
    .select(tx.fn.countAll().as('n'))
    .where('run_id', '=', run.id)
    .executeTakeFirstOrThrow()
  const count = Number(stored.n)
  await tx
    .updateTable('report_runs')
    .set({
      parameters: {
        result,
        count,
        report: input.report,
        target_id: input.settings?.epic_id ?? input.settings?.release_id,
      },
      expires_at,
      event_ids: null,
      version: sql<string>`version+1`,
    })
    .where('id', '=', run.id)
    .execute()
  return {
    state: 'SUCCEEDED' as const,
    phase: 'FINISHED' as const,
    progress: 100,
    result_expires_at: expires_at,
  }
}

export async function reportResult(tx: Tx, ctx: Context, id: string): Promise<ReportResponse> {
  const job = await ownJob(tx, ctx, id)
  if (job.kind !== 'REPORT') throw new Problem('NOT_FOUND')
  if (job.state !== 'SUCCEEDED') throw new Problem('CONFLICT')
  if (!job.result_expires_at || job.result_expires_at.getTime() <= Date.now())
    throw new Problem('LINK_EXPIRED')
  const run = await authorizedRun(tx, ctx, String(job.parameters.run_id))
  return run.parameters.result as ReportResponse
}

async function authorizedRun(tx: Tx, ctx: Context, id: string) {
  const run = await tx
    .selectFrom('report_runs')
    .select(['source_type', 'source_id', 'permission_revision', 'expires_at', 'parameters'])
    .where('id', '=', id)
    .where('actor_id', '=', ctx.user_id)
    .executeTakeFirst()
  if (!run) throw new Problem('NOT_FOUND')
  await sourceAccess(tx, ctx, { ...run, report: run.parameters.report })
  if (run.expires_at.getTime() <= Date.now() || run.permission_revision !== ctx.access_revision)
    throw new Problem('LINK_EXPIRED')
  const visible = issueVisible(ctx, 'i', false)
  const lost = await tx
    .selectFrom('report_run_items as m')
    .innerJoin('issues as i', 'i.id', 'm.issue_id')
    .select('i.id')
    .where('m.run_id', '=', id)
    .where(sql<boolean>`not (${visible})`)
    .executeTakeFirst()
  if (lost) throw new Problem('LINK_EXPIRED')
  const report = run.parameters.report
  if (report === 'EPIC' || report === 'RELEASE') {
    const id = String(run.parameters.target_id)
    await forecastTarget(tx, ctx, {
      report,
      source_id: run.source_id,
      settings: report === 'EPIC' ? { epic_id: id } : { release_id: id },
    })
  }
  if (typeof run.parameters.count === 'number') {
    const check = await tx
      .selectFrom('report_run_items')
      .select(tx.fn.countAll().as('n'))
      .where('run_id', '=', id)
      .executeTakeFirstOrThrow()
    if (Number(check.n) !== run.parameters.count) throw new Problem('LINK_EXPIRED')
  }
  return run
}

export async function reportItems(tx: Tx, ctx: Context, secret: string, id: string, input: ReportItems) {
  await authorizedRun(tx, ctx, id)
  const visible = issueVisible(ctx, 'i', false)
  const page = paging(ctx, secret, 'report/' + id, input)
  const last = page.position<{ id: string }>()
  let query = tx
    .selectFrom('report_run_items as m')
    .innerJoin('issues as i', 'i.id', 'm.issue_id')
    .select(['i.id', 'i.key', 'i.summary'])
    .distinct()
    .where(visible)
    .where('m.run_id', '=', id)
    .where('m.segment', '=', input.segment)
  if (input.series_id) query = query.where('m.series_id', '=', input.series_id)
  if (last) query = query.where('i.id', '>', last.id)
  const rows = await query
    .orderBy('i.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows, (row) => ({ id: row.id }))
}

export async function expireReports(tx: Tx) {
  await sql`with expired as (
    select id from public.report_runs where expires_at<=now() and parameters<>'{}'::jsonb
    order by expires_at limit 100 for update skip locked
  ), cleared as (
    update public.report_runs set parameters='{}'::jsonb,event_ids=null,version=version+1 where id in (select id from expired) returning id
  )
  delete from public.report_run_items where run_id in (select id from cleared)`.execute(tx)
  await sql`delete from public.report_runs where id in (select id from public.report_runs
    where expires_at<=now()-interval '1 day' order by expires_at limit 100 for update skip locked)`.execute(
    tx,
  )
}
