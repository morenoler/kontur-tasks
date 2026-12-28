import { Temporal } from '@js-temporal/polyfill'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type {
  ReportQuery,
  ReportResponse,
  ReportSegment,
  ReportSeries,
} from '../../../packages/contracts/src/reports.js'
import type { IssueRef } from '../../../packages/contracts/src/types.js'
import type { ReportSource } from './ReportButton'
import { BurnChart, Velocity } from './ReportCharts'
import { Loading } from './frame'
import { failure } from './identity'
import { IssueLink } from './issue-context'
import { useLocale, useText } from './locale'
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

function defaults(source: ReportSource, timezone: string): ReportQuery {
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
export default function ReportDialog({ source, close }: { source: ReportSource; close: () => void }) {
  const t = useText(reportText)
  const { locale } = useLocale()
  const { session, tenant, key, api } = useSite()
  const zone = session.user.timezone
  const pref = `report:markers:${tenant.id}:${session.user.id}:${source.kind}:${source.id}`
  const [marks, setMarks] = useState(() => readMarkers(pref))
  const [draft, set] = useState(() => defaults(source, zone))
  const [input, apply] = useState(draft)
  const graph = useQuery({
    queryKey: [...key, '/reports/query', input],
    gcTime: 0,
    queryFn: ({ signal }) =>
      api.request<ReportResponse>('/reports/query', { method: 'POST', body: input, signal }),
  })
  const data = graph.data
  const reports: ReportQuery['report'][] = ['BURNUP', 'BURNDOWN']
  if (source.kind === 'SPRINT') reports.unshift('SPRINT')
  if (source.velocity || source.kind === 'SPRINT') reports.push('VELOCITY')
  const unitChoice = source.kind !== 'SPRINT' && draft.report !== 'VELOCITY'
  const refresh = () => void graph.refetch()
  return (
    <Dialog size="full" className="report-view" title={t(source.kind) + ' · ' + source.name} onClose={close}>
      <form
        className="report-input"
        onSubmit={(e) => {
          e.preventDefault()
          const query = { ...draft, unit: unitChoice ? draft.unit : undefined }
          if (JSON.stringify(query) === JSON.stringify(input)) refresh()
          else apply(query)
        }}
      >
        <label className="field">
          {t('type')}
          <select
            className="control"
            value={draft.report}
            onChange={(e) => set({ ...draft, report: e.target.value as ReportQuery['report'] })}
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
        <button className="button primary" type="submit" disabled={graph.isFetching}>
          {t('calculate')}
        </button>
      </form>
      <div className="report-options">
        {draft.report !== 'VELOCITY' && (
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
              checked={!!draft.filters}
              onChange={(e) =>
                set({
                  ...draft,
                  filters: e.target.checked
                    ? { quick_filter_ids: source.quick?.map((f) => f.id) }
                    : undefined,
                })
              }
            />
            {t('quick')} · {source.quick.map((f) => f.name).join(', ')}
          </label>
        )}
      </div>
      {graph.isError ? (
        <Problem reason={graph.error} retry={refresh} />
      ) : !data ? (
        <Loading />
      ) : (
        <div className="report-result">
          <p className="small muted">
            {t(data.basis)} · {data.from} – {data.to} · {data.timezone} · {t('asOf')}{' '}
            {new Date(data.as_of).toLocaleString(locale, { timeZone: data.timezone })}
            <br />
            {data.filters?.quick_filter_ids?.length ? source.quick?.map((f) => f.name).join(', ') : t('all')}
          </p>
          {!data.series.length ? (
            <p>{t('empty')}</p>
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
      )}
    </Dialog>
  )
}
