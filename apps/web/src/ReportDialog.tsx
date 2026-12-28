import { Temporal } from '@js-temporal/polyfill'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import type { Accepted, Job } from '../../../packages/contracts/src/jobs.js'
import type {
  ReportQuery,
  ReportResponse,
  ReportSegment,
  ReportSeries,
} from '../../../packages/contracts/src/reports.js'
import type { IssueRef } from '../../../packages/contracts/src/types.js'
import type { ReportSource } from './ReportButton'
import { useFeature } from './features'
import { AnalyticsResults } from './AnalyticsResults'
import { ReportFields } from './AnalyticsForm'
import { defaultsFor, readyToQuery, reportKinds } from './analytics-model'
import { analyticsText } from './analytics-text'
import { BurnChart, Velocity } from './ReportCharts'
import { DateSpan } from './DayStamp'
import { Loading } from './frame'
import { failure } from './identity'
import { IssueLink } from './issue-context'
import { useLocale, useText } from './locale'
import { validReportDates } from './report-location'
import { reportText } from './report-text'
import { Dialog, More, Problem } from './ui'
import { usePages, useSite } from './work-context'
import './styles/reports.css'

interface Actions {
  close: () => void
  refresh: () => void
}
function Items({
  run,
  series,
  segment,
  close,
  refresh,
}: Actions & { run: string; series: string; segment: ReportSegment }) {
  const t = useText(reportText)
  const items = usePages<IssueRef>(`/reports/runs/${run}/items?series_id=${series}&segment=${segment}`)
  if (items.isError)
    return failure(items.error).status === 410 ? (
      <div role="alert">
        {t('expired')}{' '}
        <button className="button" onClick={refresh}>
          {t('reset')}
        </button>
      </div>
    ) : (
      <Problem reason={items.error} retry={refresh} />
    )
  if (items.isPending) return <Loading />
  return (
    <div className="report-items">
      {items.items.map((i) => (
        <IssueLink key={i.id} issueKey={i.key} onClick={close}>
          <strong>{i.key}</strong> · {i.summary}
        </IssueLink>
      ))}
      <More list={items} />
    </div>
  )
}

function Detail({
  result,
  series,
  marks,
  close,
  refresh,
}: Actions & { result: ReportResponse; series: ReportSeries; marks: boolean }) {
  const { locale } = useLocale()
  const t = useText(reportText)
  const [segment, choose] = useState<ReportSegment | null>(null)
  const { scope, done, remaining, unestimated } = series.totals
  const stats = {
    plan: series.plan,
    scope,
    DONE: done,
    REMAINING: remaining,
    missing: series.unit === 'COUNT' ? null : unestimated,
  }
  return (
    <section className="report-series">
      <h3>
        {t(result.report)} · {t(series.unit)}
      </h3>
      <dl className="report-totals">
        {Object.entries(stats).map(
          ([name, value]) =>
            value !== null && (
              <div key={name}>
                <dt>{t(name as keyof typeof stats)}</dt>
                <dd>{value.toLocaleString(locale)}</dd>
              </div>
            ),
        )}
      </dl>
      <BurnChart
        series={series}
        marks={marks}
        down={result.report === 'BURNDOWN'}
        timezone={result.timezone}
      />
      <div className="report-segments">
        {(['DONE', 'REMAINING', 'REMOVED'] as const).map(
          (k) =>
            (k !== 'REMOVED' || result.source_type === 'SPRINT') && (
              <button
                type="button"
                key={k}
                className="button"
                disabled={!series.counts[k]}
                aria-pressed={segment === k}
                onClick={() => choose(segment === k ? null : k)}
              >
                {t(k)} · {series.counts[k]}
              </button>
            ),
        )}
      </div>
      {segment && (
        <Items series={series.id} segment={segment} run={result.run_id} close={close} refresh={refresh} />
      )}
    </section>
  )
}

export function reportDefaults(source: ReportSource, timezone: string): ReportQuery {
  const today = Temporal.Now.plainDateISO(timezone)
  const date = (instant: string) => Temporal.Instant.from(instant).toZonedDateTimeISO(timezone).toPlainDate()
  return {
    source_id: source.id,
    source_type: source.kind,
    report: source.kind === 'SPRINT' ? 'SPRINT' : 'BURNUP',
    from: (source.start ? date(source.start) : today.subtract({ days: 29 })).toString(),
    to: (source.end ? date(source.end) : today).toString(),
    timezone,
    ...(source.kind === 'SPRINT' ? {} : { unit: source.unit ?? 'COUNT' }),
  }
}
function readMarkers(key: string) {
  try {
    return localStorage.getItem(key) !== 'off'
  } catch {
    return true
  }
}
type Presentation = {
  quick?: ReportSource['quick']
  marks: boolean
  close: () => void
}
function Result({
  data,
  quick,
  marks,
  close,
  refresh,
}: Presentation & { data: ReportResponse; refresh: () => void }) {
  const t = useText(reportText)
  const { locale } = useLocale()
  return (
    <div className="report-result">
      <p className="small muted">
        {t(data.basis)} · <DateSpan start={data.from} end={data.to} /> · {data.timezone} · {t('asOf')}{' '}
        {new Date(data.as_of).toLocaleString(locale, { timeZone: data.timezone })}
        <br />
        {data.filters?.quick_filter_ids?.length
          ? quick?.map((f) => f.name).join(', ') ||
            t('quickCount') + ' · ' + data.filters.quick_filter_ids.length
          : !data.filters?.jql && t('all')}
        {data.filters?.jql && <span> {data.filters.jql}</span>}
      </p>
      <AnalyticsResults key={data.run_id} data={data} close={close} refresh={refresh} />
      {!data.series.length ? (
        !data.analysis && !data.warnings.includes('EMPTY_PERIOD') && <p>{t('empty')}</p>
      ) : data.report === 'VELOCITY' ? (
        <>
          <h3>{t(data.report)}</h3>
          <Velocity series={data.series} />
        </>
      ) : (
        data.series.map((s) => (
          <Detail
            key={data.run_id + s.id}
            result={data}
            series={s}
            marks={marks}
            close={close}
            refresh={refresh}
          />
        ))
      )}
    </div>
  )
}

function Ready({ id, ...display }: Presentation & { id: string }) {
  const t = useText(reportText)
  const { key, api } = useSite()
  const url = '/jobs/' + id + '/report'
  const result = useQuery({
    queryKey: [...key, url],
    gcTime: 0,
    queryFn: ({ signal }) => api.request<ReportResponse>(url, { signal }),
  })
  const [expired, markExpired] = useState(false)
  const until = result.data?.expires_at
  useEffect(() => {
    if (!until) return
    const timer = setTimeout(() => markExpired(true), Math.max(0, Date.parse(until) - Date.now()))
    return () => clearTimeout(timer)
  }, [until])
  if (expired || (result.isError && failure(result.error).status === 410))
    return <p role="alert">{t('unavailable')}</p>
  if (result.isError) return <Problem reason={result.error} retry={() => void result.refetch()} />
  if (!result.data) return <Loading />
  return (
    <>
      <strong>
        {t(result.data.source_type)} · {result.data.source_name}
      </strong>
      <Result data={result.data} {...display} refresh={() => void result.refetch()} />
    </>
  )
}

export function JobReport({ id, close }: { id: string; close: () => void }) {
  const t = useText(reportText)
  return (
    <Dialog className="report-view" size="full" title={t('ready')} onClose={close}>
      <Ready id={id} close={close} marks />
    </Dialog>
  )
}

function Progress({ id, ...display }: Presentation & { id: string }) {
  const { api, key, path } = useSite()
  const t = useText(reportText)
  const url = '/jobs/' + id
  const job = useQuery({
    queryKey: [...key, url],
    gcTime: 0,
    queryFn: ({ signal }) => api.request<Job>(url, { signal }),
    refetchInterval: (q) => (['QUEUED', 'RUNNING'].includes(q.state.data?.state ?? '') ? 1500 : false),
  })
  if (job.isError) return <Problem reason={job.error} retry={() => void job.refetch()} />
  if (job.data?.state === 'SUCCEEDED') return <Ready id={id} {...display} />
  const pending = !job.data || ['QUEUED', 'RUNNING'].includes(job.data.state)
  return (
    <div className="report-pending">
      {pending ? <Loading label={t('preparing')} /> : <p role="alert">{t('interrupted')}</p>}
      <Link to={path('/admin/jobs?job=' + id)} onClick={display.close}>
        {t('track')}
      </Link>
    </div>
  )
}

type ReportProps = { source: ReportSource; close: () => void }

export default function ReportDialog({ source, close }: ReportProps) {
  const t = useText(reportText)
  return (
    <Dialog size="full" className="report-view" title={t(source.kind) + ' · ' + source.name} onClose={close}>
      <ReportContent source={source} close={close} />
    </Dialog>
  )
}

export function ReportContent({
  source,
  close,
  initial,
  navigate,
}: ReportProps & {
  initial?: ReportQuery
  navigate?: (input: ReportQuery) => boolean
}) {
  const t = useText(reportText)
  const { session, tenant, key, api } = useSite()
  const zone = session.user.timezone
  const pref = `report:markers:${tenant.id}:${session.user.id}:${source.kind}:${source.id}`
  const [marks, setMarks] = useState(() => readMarkers(pref))
  const [draft, set] = useState(() => initial ?? reportDefaults(source, zone))
  const [{ input, idempotencyKey }, apply] = useState(() => ({
    input: draft,
    idempotencyKey: crypto.randomUUID(),
  }))
  const graph = useQuery({
    queryKey: [...key, '/reports/query', input, idempotencyKey],
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) =>
      api.request<ReportResponse | Accepted>('/reports/query', {
        method: 'POST',
        body: input,
        idempotencyKey,
        signal,
      }),
  })
  const data = graph.data
  const a = useText(analyticsText)
  const integrations = useFeature('INTEGRATIONS')
  const reports = reportKinds(source.kind, source.velocity).filter((k) => k !== 'DELIVERY' || integrations)
  const unitChoice =
    source.kind !== 'SPRINT' && ['BURNUP', 'BURNDOWN', 'RELEASE', 'EPIC'].includes(draft.report)
  const marksChoice = ['SPRINT', 'BURNUP', 'BURNDOWN', 'RELEASE', 'EPIC'].includes(draft.report)
  const datesValid = validReportDates(draft.from, draft.to)
  const valid = datesValid && readyToQuery(draft.report, draft.settings)
  const jql = draft.filters?.jql?.trim() || undefined
  const quick_filter_ids = draft.filters?.quick_filter_ids
  const filters =
    draft.report === 'DELIVERY' || (!jql && !quick_filter_ids?.length) ? undefined : { quick_filter_ids, jql }
  const settings =
    draft.report === 'DELIVERY'
      ? {
          service: draft.settings?.service?.trim() || undefined,
          environment: draft.settings?.environment?.trim() || undefined,
        }
      : draft.settings
  const next = { ...draft, unit: unitChoice ? draft.unit : undefined, settings, filters }
  const changed = JSON.stringify(next) !== JSON.stringify(input)
  const refresh = () => apply({ input, idempotencyKey: crypto.randomUUID() })
  return (
    <>
      <form
        className="report-input"
        onSubmit={(e) => {
          e.preventDefault()
          if (!valid || graph.isFetching || navigate?.(next)) return
          apply({ input: next, idempotencyKey: crypto.randomUUID() })
        }}
      >
        <label className="field">
          {t('type')}
          <select
            className="control"
            value={draft.report}
            onChange={(e) => {
              const report = e.target.value as ReportQuery['report']
              set({ ...draft, report, settings: defaultsFor(report) })
            }}
          >
            {reports.map((kind) => (
              <option key={kind} value={kind}>
                {t(kind)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          {t('from')}
          <input
            className="control"
            type="date"
            required
            value={draft.from}
            max={draft.to}
            onChange={(e) => set({ ...draft, from: e.target.value })}
          />
        </label>
        <label className="field">
          {t('to')}
          <input
            className="control"
            type="date"
            required
            value={draft.to}
            min={draft.from}
            onChange={(e) => set({ ...draft, to: e.target.value })}
          />
        </label>
        {unitChoice && (
          <label className="field">
            {t('unit')}
            <select
              className="control"
              value={draft.unit}
              onChange={(e) => set({ ...draft, unit: e.target.value as ReportSeries['unit'] })}
            >
              {(['COUNT', 'POINTS', 'SECONDS'] as const).map((k) => (
                <option key={k} value={k}>
                  {t(k)}
                </option>
              ))}
            </select>
          </label>
        )}
        <ReportFields source={source} draft={draft} update={set} />
        <button className="button primary" type="submit" disabled={graph.isFetching || !valid}>
          {t('calculate')}
        </button>
      </form>
      {!datesValid && (
        <p role="alert" className="note warning">
          {t('invalidPeriod')}
        </p>
      )}
      <div className="report-options">
        {marksChoice && (
          <label>
            <input
              type="checkbox"
              checked={marks}
              onChange={(e) => {
                const enabled = e.target.checked
                setMarks(enabled)
                try {
                  localStorage.setItem(pref, enabled ? 'on' : 'off')
                } catch {
                  /* Browser storage is optional. */
                }
              }}
            />
            {t('markers')}
          </label>
        )}
        {!!source.quick?.length && (
          <label>
            <input
              type="checkbox"
              checked={!!quick_filter_ids?.length}
              onChange={(e) =>
                set({
                  ...draft,
                  filters: {
                    ...draft.filters,
                    quick_filter_ids: e.target.checked ? source.quick?.map((f) => f.id) : undefined,
                  },
                })
              }
            />
            {t('quick')} · {source.quick.map((f) => f.name).join(', ')}
          </label>
        )}
      </div>
      {changed && (
        <p className="small note" role="status">
          {a('changed')}
        </p>
      )}
      <div className="report-output" role="group" aria-label={t('results')} tabIndex={-1}>
        {graph.isError ? (
          <Problem reason={graph.error} retry={() => void graph.refetch()} />
        ) : !data ? (
          <Loading />
        ) : 'job_id' in data ? (
          <Progress key={data.job_id} id={data.job_id} quick={source.quick} close={close} marks={marks} />
        ) : (
          <Result data={data} quick={source.quick} close={close} refresh={refresh} marks={marks} />
        )}
      </div>
    </>
  )
}
