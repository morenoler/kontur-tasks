import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ReportItems, ReportQuery, ReportResponse } from '../../contracts/src/reports.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { paging } from './members.js'
import { issueVisible } from './permissions.js'
import { reportPeriod, replay } from './report-series.js'
import { sourceAccess, scopeReport } from './report-source.js'
import { selectionTimeline, sprintTimelines } from './report-timelines.js'

export async function queryReport(tx: Tx, ctx: Context, input: ReportQuery): Promise<ReportResponse> {
  const asOf = new Date()
  const as_of = asOf.toISOString()
  const period = reportPeriod(input, asOf)
  const scope = await scopeReport(tx, ctx, input, as_of)
  const streams = scope.historical
    ? await sprintTimelines(tx, ctx, input, scope, period)
    : [await selectionTimeline(tx, ctx, input, scope, period)]
  const calculated = streams.map((s) => replay(s, period))
  const series = calculated.map((s) => s.series)
  const { source_type, source_id, report, from, to, timezone, filters, settings } = input
  const expires_at = new Date(asOf.getTime() + 900000)
  const run = await tx
    .insertInto('report_runs')
    .values({
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      source_type,
      source_id,
      snapshot_at: asOf,
      permission_revision: ctx.access_revision,
      expires_at,
      parameters: { report, from, to, timezone, unit: input.unit },
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  for (const item of calculated) {
    if (!item.items.length) continue
    await sql`insert into public.report_run_items(tenant_id, run_id, series_id, issue_id, segment)
      select ${ctx.tenant_id}::uuid,${run.id}::uuid,${item.series.id}::uuid,record.issue_id,record.segment
      from jsonb_to_recordset(${JSON.stringify(item.items)}::jsonb) as record(issue_id uuid,segment text)`.execute(
      tx,
    )
  }
  const warnings: string[] = []
  if (!series.length) warnings.push('EMPTY_PERIOD')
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
    totals: series.length === 1 ? series[0]!.totals : null,
    warnings,
  }
}

export async function reportItems(tx: Tx, ctx: Context, secret: string, id: string, input: ReportItems) {
  const run = await tx
    .selectFrom('report_runs')
    .selectAll()
    .where('id', '=', id)
    .where('actor_id', '=', ctx.user_id)
    .executeTakeFirst()
  if (!run) throw new Problem('NOT_FOUND')
  await sourceAccess(tx, ctx, run)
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
    update public.report_runs set parameters='{}'::jsonb,version=version+1 where id in (select id from expired) returning id
  )
  delete from public.report_run_items where run_id in (select id from cleared)`.execute(tx)
  await sql`delete from public.report_runs where id in (select id from public.report_runs
    where expires_at<=now()-interval '1 day' order by expires_at limit 100 for update skip locked)`.execute(
    tx,
  )
}
