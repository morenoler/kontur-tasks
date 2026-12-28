import { useMemo, useState } from 'react'
import type { ControlResult, FlowResult, QueueResult } from '../../../packages/contracts/src/analytics.js'
import { flowBands, summarySeries } from './analytics-model'
import { analyticsText } from './analytics-text'
import { chartColor, Pager } from './AnalyticsChart'
import { useLocale, useText } from './locale'
import { reportText } from './report-text'

type Line = { label: string; values: number[] }
export function DailyTable({ dates, lines }: { dates: string[]; lines: Line[] }) {
  const t = useText(reportText)
  const { locale } = useLocale()
  const [expanded, toggle] = useState(false)
  const [first, select] = useState(0)
  return (
    <details className="report-detail" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>{t('values')}</summary>
      {expanded && (
        <>
          <div tabIndex={0} role="region" aria-label={t('values')}>
            <table>
              <thead>
                <tr>
                  <th scope="col">{t('day')}</th>
                  {lines.map((l, i) => (
                    <th key={i} scope="col">
                      {l.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {dates.slice(first, first + 40).map((day, index) => (
                  <tr key={day}>
                    <th scope="row">{day}</th>
                    {lines.map((line, i) => (
                      <td key={i}>{line.values[first + index]?.toLocaleString(locale) ?? '—'}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager name={t('values')} first={first} size={40} total={dates.length} change={select} />
        </>
      )}
    </details>
  )
}
type Props = { title: string; dates: string[]; lines: Line[]; bands?: number[][] }
function History({ title, dates, lines, bands }: Props) {
  const { locale } = useLocale()
  const points = bands ?? lines.map((l) => l.values)
  const maximum = points.reduce((value, one) => one.reduce((acc, v) => Math.max(acc, v), value), 1)
  const top = maximum < 4 ? maximum : 4 * Math.ceil(maximum / 4)
  const x = (i: number) => (dates.length === 1 ? 334 : 44 + (i * 580) / (dates.length - 1))
  const y = (n: number) => 220 - (n * 195) / top
  const shortDate = (day: string) =>
    new Date(day + 'T00:00:00Z').toLocaleDateString(locale, {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'short',
    })
  const values = summarySeries(dates.length, 700)
  const ticks = summarySeries(top + 1, 5)
  return (
    <div className="report-chart">
      <div className="analytics-legend">
        {lines.map(({ label }, i) => (
          <span key={i}>
            <i style={{ background: chartColor(i) }} />
            {label}
          </span>
        ))}
      </div>
      <svg role="img" aria-label={title} className="analysis-plot" viewBox="0 0 676 262">
        {ticks.map((n) => (
          <g key={n}>
            <line x1={44} x2={624} y1={y(n)} y2={y(n)} stroke="var(--line)" />
            <text x={37} y={y(n) + 5} textAnchor="end">
              {n.toLocaleString(locale, { notation: 'compact' })}
            </text>
          </g>
        ))}
        {bands
          ? bands.map((counts, i) => {
              const edge = (row: number[], n: number) => x(n) + ',' + y(row[n] ?? 0)
              const lower = bands[i - 1]
              const points =
                dates.length === 1
                  ? [
                      44 + ',' + y(counts[0] ?? 0),
                      624 + ',' + y(counts[0] ?? 0),
                      624 + ',' + y(lower?.[0] ?? 0),
                      44 + ',' + y(lower?.[0] ?? 0),
                    ]
                  : [
                      ...values.map((n) => edge(counts, n)),
                      ...values
                        .slice()
                        .reverse()
                        .map((n) => (lower ? edge(lower, n) : x(n) + ',220')),
                    ]
              return <polygon key={i} fill={chartColor(i)} fillOpacity=".87" points={points.join(' ')} />
            })
          : lines.map(({ values: series }, i) => (
              <g key={i} fill={chartColor(i)}>
                <polyline
                  fill="none"
                  stroke={chartColor(i)}
                  strokeWidth="2.8"
                  points={values.map((n) => x(n) + ',' + y(series[n] ?? 0)).join(' ')}
                />
                {series.length < 50 &&
                  series.map((n, j) => (
                    <circle key={j} r={3.5} cx={x(j)} cy={y(n)}>
                      <title>
                        {dates[j]} · {n}
                      </title>
                    </circle>
                  ))}
              </g>
            ))}
        {summarySeries(dates.length, 4).map((n) => (
          <text key={n} x={x(n)} y={248} textAnchor="middle">
            {shortDate(dates[n]!)}
          </text>
        ))}
      </svg>
      <DailyTable dates={dates} lines={lines} />
    </div>
  )
}
export function FlowChart({ flow }: { flow: FlowResult }) {
  const t = useText(analyticsText)
  const r = useText(reportText)
  const stacked = useMemo(() => flowBands(flow.days), [flow])
  const lines = flow.columns.map((c, i) => ({
    label: c.id ? c.name : t('outside'),
    values: flow.days.map((d) => d.counts[i] ?? 0),
  }))
  return <History title={r('FLOW')} lines={lines} dates={flow.days.map((d) => d.date)} bands={stacked} />
}
export function QueueChart({ queue }: { queue: QueueResult }) {
  const t = useText(analyticsText)
  const r = useText(reportText)
  const lines = [
    { label: t('created'), values: queue.days.map((d) => d.created) },
    { label: t('resolved'), values: queue.days.map((d) => d.completed) },
  ]
  return <History title={r('QUEUE')} dates={queue.days.map((d) => d.date)} lines={lines} />
}
export function ControlChart({ data, timezone }: { data: ControlResult; timezone: string }) {
  const { locale } = useLocale()
  const t = useText(analyticsText)
  const r = useText(reportText)
  const sorted = useMemo(
    () => [...data.items].sort((a, b) => Date.parse(a.exit_at) - Date.parse(b.exit_at)),
    [data],
  )
  if (!sorted.length) return <p className="small muted">{r('empty')}</p>
  const max = sorted.reduce((m, v) => Math.max(m, v.seconds), 1)
  const factor = max >= 3600 ? 3600 : max >= 60 ? 60 : 1
  const first = Date.parse(sorted[0]!.exit_at),
    last = Date.parse(sorted.at(-1)!.exit_at)
  const x = (ts: number) => (first === last ? 334 : 66 + ((ts - first) * 536) / (last - first))
  const y = (n: number) => 220 - (n * 184) / max
  const format = (s: number) =>
    (s / factor).toLocaleString(locale, { maximumFractionDigits: 2 }) +
    ' ' +
    t(factor === 3600 ? 'shortHours' : factor === 60 ? 'shortMin' : 'shortSec')
  const compact = (ms: number) =>
    new Date(ms).toLocaleString(locale, {
      timeZone: timezone,
      day: 'numeric',
      month: 'short',
      ...(last - first < 86400000 ? { hour: '2-digit', minute: '2-digit' } : {}),
    })
  const median = data.median_seconds
  return (
    <div className="report-chart">
      <div className="analytics-legend">
        <span>
          <i style={{ background: chartColor(0) }} />
          {t('elapsed')}
        </span>
        {median !== null && (
          <span>
            <i style={{ background: chartColor(2) }} />
            {t('median_seconds')}
          </span>
        )}
      </div>
      <svg role="img" aria-label={r('CONTROL')} className="analysis-plot" viewBox="0 0 676 262">
        {[0, 0.25, 0.5, 0.75, 1].map((tick) => (
          <g key={tick}>
            <line x1={66} x2={602} y1={y(max * tick)} y2={y(max * tick)} stroke="var(--line)" />
            <text x={62} y={y(max * tick) + 5} textAnchor="end">
              {((max * tick) / factor).toLocaleString(locale, {
                notation: 'compact',
                maximumFractionDigits: 2,
              })}
            </text>
          </g>
        ))}
        <text x={66} y={18} textAnchor="start">
          {t(factor === 3600 ? 'shortHours' : factor === 60 ? 'shortMin' : 'shortSec')}
        </text>
        {median !== null && (
          <line
            x1={66}
            x2={602}
            y1={y(median)}
            y2={y(median)}
            strokeDasharray="4 3"
            strokeWidth="2"
            stroke={chartColor(2)}
          />
        )}
        {sorted.map((row) => (
          <circle
            key={row.issue_id}
            cx={x(Date.parse(row.exit_at))}
            cy={y(row.seconds)}
            fill={chartColor(0)}
            r={4.5}
            opacity={0.75}
          >
            <title>
              {compact(Date.parse(row.exit_at))} · {format(row.seconds)}
            </title>
          </circle>
        ))}
        {[...new Set([first, last])].map((ms) => (
          <text
            key={ms}
            x={x(ms)}
            textAnchor={first === last ? 'middle' : ms === first ? 'start' : 'end'}
            y={248}
          >
            {compact(ms)}
          </text>
        ))}
      </svg>
    </div>
  )
}
