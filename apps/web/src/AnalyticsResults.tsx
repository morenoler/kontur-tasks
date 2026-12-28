import { useState } from 'react'
import type { ReportResponse } from '../../../packages/contracts/src/reports.js'
import type { ControlResult, ForecastResult, QueueResult } from '../../../packages/contracts/src/analytics.js'
import type { DeliveryMetrics } from '../../../packages/contracts/src/development.js'
import { analyticsText } from './analytics-text'
import { CustomChart } from './AnalyticsChart'
import { ControlChart, FlowChart, QueueChart } from './AnalyticsHistory'
import { SegmentDrawer, useElapsed, type ChartSelection } from './AnalyticsIssues'
import { DayStamp } from './DayStamp'
import { useLocale, useText } from './locale'
import { reportText } from './report-text'
import './styles/analytics.css'

function Stats({
  values,
}: {
  values: Pick<ControlResult, 'count' | 'mean_seconds' | 'median_seconds' | 'p95_seconds'>
}) {
  const t = useText(analyticsText)
  const { locale } = useLocale()
  const elapsed = useElapsed()
  return (
    <dl className="report-totals">
      {(['count', 'mean_seconds', 'median_seconds', 'p95_seconds'] as const).map((k) => (
        <div key={k}>
          <dt>{t(k)}</dt>
          <dd>{k === 'count' ? values[k].toLocaleString(locale) : elapsed(values[k])}</dd>
        </div>
      ))}
    </dl>
  )
}
function Queue({ queue, choose }: { queue: QueueResult; choose: (selection: ChartSelection) => void }) {
  const t = useText(analyticsText)
  const { locale } = useLocale()
  const elapsed = useElapsed()
  return (
    <>
      <p className="small muted">{t('queueHint')}</p>
      <QueueChart queue={queue} />
      {(['OPEN', 'RESOLVED'] as const).map((segment) => {
        const values = segment === 'OPEN' ? queue.open : queue.resolved
        return (
          <section className="analytics-stat-group" key={segment}>
            <button
              className="button compact"
              type="button"
              disabled={!values.count}
              onClick={() => choose({ segment, label: t(segment) })}
            >
              {t(segment)} · {values.count.toLocaleString(locale)}
            </button>
            <Stats values={values} />
          </section>
        )
      })}
      <h3>{t('workload')}</h3>
      {queue.workload.length > 0 ? (
        <div className="analytics-scroll" tabIndex={0} role="region" aria-label={t('workload')}>
          <table>
            <thead>
              <tr>
                {(['ASSIGNEE', 'count', 'remaining', 'logged'] as const).map((k) => (
                  <th key={k} scope="col">
                    {t(k)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {queue.workload.map((r, i) => (
                <tr key={r.user_id ?? i}>
                  <th scope="row">{r.name ?? t('unassigned')}</th>
                  <td>{r.count.toLocaleString(locale)}</td>
                  <td>{elapsed(r.remaining_seconds)}</td>
                  <td>{elapsed(r.logged_seconds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="small muted">{t('noneFound')}</p>
      )}
    </>
  )
}
function Forecast({ forecast }: { forecast: ForecastResult }) {
  const t = useText(analyticsText)
  const labels = useText(reportText)
  const { locale } = useLocale()
  return (
    <section className="analytics-forecast">
      <h3>{t('forecast')}</h3>
      {forecast.reason && (
        <p className="note warning">
          <strong>{t('missing')}</strong> · {t(forecast.reason)}
        </p>
      )}
      <ol aria-label={t('weeks')}>
        {forecast.weeks.map((week) => (
          <li key={week.start}>
            <DayStamp day={week.start} />
            <strong>{week.amount.toLocaleString(locale)}</strong>
          </li>
        ))}
      </ol>
      <dl className="report-totals">
        <div>
          <dt>{t('perWeek')}</dt>
          <dd>{forecast.median.toLocaleString(locale)}</dd>
        </div>
        <div>
          <dt>{labels('REMAINING')}</dt>
          <dd>{forecast.remaining.toLocaleString(locale)}</dd>
        </div>
        <div>
          <dt>{t('remainingWeeks')}</dt>
          <dd>{forecast.remaining_weeks?.toLocaleString(locale) ?? '—'}</dd>
        </div>
      </dl>
    </section>
  )
}
function Delivery({ data }: { data: DeliveryMetrics }) {
  const t = useText(analyticsText)
  const { locale } = useLocale()
  const elapsed = useElapsed()
  return (
    <dl className="report-totals">
      {(['deployments', 'frequency_per_week', 'delivered', 'omitted', 'median_seconds'] as const).map((k) => (
        <div key={k}>
          <dt>{t(k === 'median_seconds' ? 'lead' : k)}</dt>
          <dd>
            {k === 'median_seconds'
              ? elapsed(data[k])
              : data[k].toLocaleString(locale, { maximumFractionDigits: 2 })}
          </dd>
        </div>
      ))}
    </dl>
  )
}
export function AnalyticsResults({
  data,
  refresh,
  close,
}: {
  data: ReportResponse
  refresh: () => void
  close: () => void
}) {
  const t = useText(analyticsText)
  const labels = useText(reportText)
  const [selection, choose] = useState<ChartSelection>()
  const { control, flow, queue, forecast, delivery, custom } = data.analysis ?? {}
  const target = data.series[0]?.name
  const warnings = data.warnings.filter((w): w is 'UNESTIMATED' | 'MIXED_UNITS' | 'EMPTY_PERIOD' =>
    ['UNESTIMATED', 'MIXED_UNITS', 'EMPTY_PERIOD'].includes(w),
  )
  return (
    <>
      {warnings.map((k) => (
        <p className="small muted" key={k}>
          {t(k)}
        </p>
      ))}
      {data.analysis && (
        <div className="analytics-results">
          <h3>
            {labels(data.report)}
            {forecast && target ? ' · ' + target : ''}
          </h3>
          {control && (
            <>
              <p className="small muted">{t('controlHint')}</p>
              <Stats values={control} />
              <ControlChart data={control} timezone={data.timezone} />
              <button
                className="button"
                type="button"
                disabled={!control.count}
                onClick={() => choose({ segment: 'CONTROL', label: t('CONTROL') })}
              >
                {t('CONTROL')} · {control.count}
              </button>
            </>
          )}
          {flow && (
            <>
              <p className="small muted">{t('flowHint')}</p>
              <FlowChart flow={flow} />
            </>
          )}
          {queue && <Queue queue={queue} choose={choose} />}
          {forecast && <Forecast forecast={forecast} />}
          {delivery && (
            <>
              <p className="muted small">
                {t('service')} · {data.settings?.service ?? t('any')} · {t('environment')} ·{' '}
                {data.settings?.environment ?? t('any')}
              </p>
              <Delivery data={delivery} />
            </>
          )}
          {custom && (
            <>
              <div className="analytics-legend">
                {custom.group_fields.map((k) => (
                  <span className="badge" key={k}>
                    {t(k)}
                  </span>
                ))}
                {data.settings?.overdue && <span className="badge">{t('overdue')}</span>}
              </div>
              <CustomChart
                type={
                  custom.group_fields.length === 2 ? 'MATRIX' : custom.group_fields.length ? 'BAR' : 'NUMBER'
                }
                custom={custom}
                choose={choose}
              />
            </>
          )}
          {selection && (
            <SegmentDrawer
              data={data}
              selection={selection}
              close={() => choose(undefined)}
              open={close}
              refresh={refresh}
            />
          )}
        </div>
      )}
    </>
  )
}
