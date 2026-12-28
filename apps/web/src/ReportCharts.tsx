import { DayStamp } from './DayStamp'
import { useMemo, useState } from 'react'
import type { ReportSeries } from '../../../packages/contracts/src/reports.js'
import { useLocale, useText } from './locale'
import { reportText } from './report-text'
import { chartTicks, groupMarkers } from './report-scale'

const pageSize = 50

export function BurnChart({
  series,
  down,
  marks,
  timezone,
}: {
  series: ReportSeries
  down: boolean
  marks: boolean
  timezone: string
}) {
  const { locale } = useLocale()
  const t = useText(reportText)
  const points = series.points
  const [offset, setOffset] = useState(0)
  const origin = Date.parse(points[0]?.at ?? '')
  const duration = Date.parse(points.at(-1)?.at ?? '') - origin
  const changes = useMemo(
    () => (marks && points.length ? groupMarkers(series.markers, origin, duration) : []),
    [marks, points.length, series.markers, origin, duration],
  )
  if (!points.length) return <p className="muted">{t('empty')}</p>
  const first = points[0]!
  const last = points.at(-1)!
  const fmt = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 2 })
  const date = new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    ...(first.date === last.date
      ? { timeStyle: 'medium' }
      : { day: 'numeric', month: 'short', year: 'numeric' }),
  })
  const stamp = new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    dateStyle: 'short',
    timeStyle: 'medium',
  })
  const max = points.reduce((m, p) => Math.max(m, down ? p.remaining : p.scope), 1)
  const x = (at: string) => (duration ? 68 + ((Date.parse(at) - origin) / duration) * 530 : 333)
  const y = (value: number) => 196 - (165 * value) / max
  const title = t(down ? 'BURNDOWN' : 'BURNUP')
  const lines = down ? (['remaining'] as const) : (['scope', 'done'] as const)
  const names = { remaining: 'REMAINING', scope: 'scope', done: 'DONE' } as const
  return (
    <div className="report-chart">
      <div className="report-legend">
        {lines.map((k) => (
          <span key={k} className={'line-' + k}>
            {t(names[k])}
          </span>
        ))}
      </div>
      <svg className="burn-chart" role="img" viewBox="0 0 630 233" aria-label={title}>
        <title>{title}</title>
        {chartTicks(max, series.unit).map((value) => (
          <g key={value}>
            <path
              d={`M68 ${y(value)}H598`}
              stroke="var(--line)"
              strokeDasharray={value ? '3 4' : undefined}
            />
            <text x="60" y={y(value) + 4} textAnchor="end">
              {fmt.format(value)}
            </text>
          </g>
        ))}
        {lines.map((k) => (
          <g className={'line-' + k} key={k}>
            <path
              d={points.map((p, i) => (i ? `H${x(p.at)}V${y(p[k])}` : `M${x(p.at)} ${y(p[k])}`)).join(' ')}
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinejoin="round"
            />
            {(points.length < 65 ? points : [first, last]).map((p, i) => (
              <circle key={i} cx={x(p.at)} cy={y(p[k])} r="4" stroke="var(--surface)" fill="currentColor">
                <title>
                  {stamp.format(new Date(p.at))} · {p[k].toLocaleString(locale)}
                </title>
              </circle>
            ))}
          </g>
        ))}
        {marks &&
          changes.map(({ first: m, position, count, mixed }, i) => (
            <g key={i} className={'change-' + (mixed ? 'multiple' : m.kind)}>
              <path d={`M${position} 21V196`} opacity=".35" stroke="currentColor" strokeDasharray="4 4" />
              <circle cx={position} cy={13} r={count > 1 ? 6 : 5} fill="currentColor">
                <title>
                  {count > 1
                    ? t('changes') + ' · ' + count
                    : t(m.kind) + ' · ' + stamp.format(new Date(m.at))}
                </title>
              </circle>
            </g>
          ))}
        <text x="68" y="220">
          {date.format(new Date(first.at))}
        </text>
        {first !== last && (
          <text x="598" y="220" textAnchor="end">
            {date.format(new Date(last.at))}
          </text>
        )}
      </svg>
      {marks && series.markers.length > 0 && (
        <details className="report-detail">
          <summary>
            {t('changes')} · {series.markers.length}
          </summary>
          {series.markers.length > pageSize && (
            <div className="change-pages">
              <button
                className="button compact"
                type="button"
                disabled={!offset}
                onClick={() => setOffset(offset - pageSize)}
              >
                {t('previous')}
              </button>
              <span role="status">
                {offset + 1}–{Math.min(offset + pageSize, series.markers.length)} / {series.markers.length}
              </span>
              <button
                className="button compact"
                type="button"
                disabled={offset + pageSize >= series.markers.length}
                onClick={() => setOffset(offset + pageSize)}
              >
                {t('next')}
              </button>
            </div>
          )}
          <ol key={offset} start={offset + 1}>
            {series.markers.slice(offset, offset + pageSize).map((m, i) => (
              <li key={i}>
                <strong className={'change-' + m.kind}>{t(m.kind)}</strong> · {stamp.format(new Date(m.at))} ·{' '}
                {m.before?.toLocaleString(locale) ?? '—'} → {m.after?.toLocaleString(locale) ?? '—'}
              </li>
            ))}
          </ol>
        </details>
      )}
      <details className="report-detail">
        <summary>{t('values')}</summary>
        <div>
          <table>
            <thead>
              <tr>
                {(['day', 'scope', 'DONE', 'REMAINING', 'missing'] as const).map((k) => (
                  <th scope="col" key={k}>
                    {t(k)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {points.map((p, i) => (
                <tr key={i}>
                  <th scope="row">
                    <DayStamp day={p.date} /> · {t(p.phase)}
                  </th>
                  {[p.scope, p.done, p.remaining, p.unestimated].map((n, j) => (
                    <td key={j}>{n.toLocaleString(locale)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

export function Velocity({ series }: { series: ReportSeries[] }) {
  const t = useText(reportText)
  const { locale } = useLocale()
  const units = [...new Set(series.map((s) => s.unit))]
  return (
    <div className="report-velocity">
      <div className="report-legend">
        <span className="line-scope">{t('plan')}</span>
        <span className="line-done">{t('actual')}</span>
      </div>
      {units.map((unit) => {
        const group = series.filter((s) => s.unit === unit)
        const max = group.reduce((n, s) => Math.max(n, s.plan ?? 0, s.actual ?? 0), 1)
        return (
          <section key={unit}>
            <h3>{t(unit)}</h3>
            <div role="img" aria-label={t('VELOCITY')} aria-describedby={'group-' + unit}>
              {group.map((s) => (
                <div key={s.id} className="velocity-row">
                  <strong>{s.name}</strong>
                  <div>
                    {(['plan', 'actual'] as const).map((k) => (
                      <div className={'velocity-bar ' + (k === 'plan' ? 'line-scope' : 'line-done')} key={k}>
                        <div>
                          <span style={{ width: ((s[k] ?? 0) * 100) / max + '%' }} />
                        </div>
                        <b>{s[k]?.toLocaleString(locale) ?? t('active')}</b>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <p className="sr-only" id={'group-' + unit}>
              {group
                .map((s) => [s.name, t('plan'), s.plan, t('actual'), s.actual ?? t('active')].join(' '))
                .join('. ')}
            </p>
          </section>
        )
      })}
    </div>
  )
}
