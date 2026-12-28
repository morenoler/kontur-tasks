import { useMemo, useState, type CSSProperties } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { CustomResult } from '../../../packages/contracts/src/analytics.js'
import type { ChartSelection } from './AnalyticsIssues'
import type { Shape } from './analytics-model'
import { analyticsText } from './analytics-text'
import { useLocale, useText } from './locale'
import { reportText } from './report-text'

const colors = [
  '#315ac6',
  '#067960',
  '#b45114',
  '#7841b5',
  '#007ca1',
  '#b53467',
  '#667411',
  '#595bc3',
  '#88512a',
  '#526b85',
]
export const chartColor = (i: number) => colors[i % colors.length]!
type Bucket = CustomResult['segments'][number]
type Label = string | null
type Action = (selection: ChartSelection) => void

export function Pager({
  name,
  first,
  size,
  total,
  change,
}: {
  name: string
  first: number
  size: number
  total: number
  change: (next: number) => void
}) {
  const r = useText(reportText)
  if (total <= size) return null
  return (
    <div className="analytics-pager">
      <button
        className="icon-button"
        type="button"
        aria-label={name + ' · ' + r('previous')}
        disabled={!first}
        onClick={() => change(Math.max(0, first - size))}
      >
        <ChevronLeft size={16} aria-hidden />
      </button>
      <span>
        {name} · {first + 1}–{Math.min(total, first + size)} / {total}
      </span>
      <button
        className="icon-button"
        type="button"
        aria-label={name + ' · ' + r('next')}
        disabled={first + size >= total}
        onClick={() => change(first + size)}
      >
        <ChevronRight size={16} aria-hidden />
      </button>
    </div>
  )
}

function Matrix({ custom, choose }: { custom: CustomResult; choose: Action }) {
  const t = useText(analyticsText)
  const { locale } = useLocale()
  const [row, setRow] = useState(0),
    [col, setCol] = useState(0)
  const table = useMemo(() => {
    const rows = new Map<Label, Map<Label, Bucket[]>>()
    const columns = new Set<Label>()
    let max = 0
    for (const item of custom.segments) {
      const y = item.labels[0] ?? null,
        x = item.labels[1] ?? null
      columns.add(x)
      if (!rows.has(y)) rows.set(y, new Map())
      const row = rows.get(y)!
      // Labels need not be unique. Keep every independently addressable bucket.
      if (!row.has(x)) row.set(x, [])
      row.get(x)!.push(item)
      max = Math.max(max, item.value)
    }
    return { rows: [...rows], cols: [...columns], max: max || 1 }
  }, [custom])
  const label = (v: Label) => v ?? t('missingLabel')
  const [first, second] = custom.group_fields
  const visible = table.cols.slice(col, col + 8)
  return (
    <div className="analytics-matrix">
      <div role="region" aria-label={t('rows') + ' · ' + t('cols')} tabIndex={0} className="analytics-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">
                {first ? t(first) : t('rows')} / {second ? t(second) : t('cols')}
              </th>
              {visible.map((x, i) => (
                <th key={i} scope="col">
                  {label(x)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.slice(row, row + 18).map(([y, line], i) => (
              <tr key={i}>
                <th scope="row">{label(y)}</th>
                {visible.map((x, j) => (
                  <td key={j}>
                    {line.get(x)?.map((item) => {
                      const name = label(y) + ' · ' + label(x)
                      const value = item.value.toLocaleString(locale)
                      return (
                        <button
                          key={item.segment}
                          type="button"
                          aria-label={name + ' · ' + value}
                          style={
                            { '--intensity': String(0.05 + (0.18 * item.value) / table.max) } as CSSProperties
                          }
                          onClick={() => choose({ segment: item.segment, label: name })}
                        >
                          {value}
                        </button>
                      )
                    }) ?? '—'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager name={t('cols')} first={col} size={8} total={table.cols.length} change={setCol} />
      <Pager name={t('rows')} first={row} size={18} total={table.rows.length} change={setRow} />
    </div>
  )
}
function Series({
  type,
  items,
  label,
  choose,
}: {
  type: Shape
  items: Bucket[]
  label: (row: Bucket) => string
  choose: Action
}) {
  const { locale } = useLocale()
  const t = useText(analyticsText)
  const [start, change] = useState(0)
  const perPage = 10
  const page = items.slice(start, start + perPage)
  const { max, sum } = useMemo(
    () =>
      items.reduce((acc, r) => ({ max: Math.max(acc.max, r.value), sum: acc.sum + r.value }), {
        max: 1,
        sum: 0,
      }),
    [items],
  )
  const open = (row: Bucket) => choose({ segment: row.segment, label: label(row) })
  const x = (i: number) => (page.length === 1 ? 150 : 12 + (276 * i) / (page.length - 1))
  const y = (item: Bucket) => 108 - (94 * item.value) / max
  const share = (item: Bucket) => (sum ? (100 * item.value) / sum : 0)
  const offset = (i: number) => page.slice(0, i).reduce((total, r) => total + share(r), 0)
  const show = (item: Bucket) => item.value.toLocaleString(locale)
  return (
    <>
      <div className={'analytics-series chart-' + type}>
        {type === 'PIE' && (
          <svg viewBox="0 0 124 124" className="analytics-pie" aria-hidden="true">
            <circle r="47" cx="62" cy="62" fill="none" stroke="#e0e6f0" strokeWidth="23" />
            {page.map(
              (item, i) =>
                item.value > 0 && (
                  <circle
                    key={item.segment}
                    r="47"
                    cx="62"
                    cy="62"
                    fill="none"
                    stroke={chartColor(i)}
                    strokeWidth="23"
                    transform="rotate(-90 62 62)"
                    pathLength="100"
                    strokeDasharray={share(item) + ' ' + (100 - share(item))}
                    strokeDashoffset={-offset(i)}
                    onClick={() => open(item)}
                  >
                    <title>
                      {label(item)} · {show(item)}
                    </title>
                  </circle>
                ),
            )}
          </svg>
        )}
        {type === 'LINE' && (
          <svg className="analytics-line" viewBox="0 0 300 122" aria-hidden="true">
            {[14, 61, 108].map((v) => (
              <line key={v} x1={6} y1={v} x2={294} y2={v} stroke="var(--line)" />
            ))}
            <polyline
              fill="none"
              stroke={chartColor(0)}
              strokeWidth="2.5"
              points={page.map((s, i) => x(i) + ',' + y(s)).join(' ')}
            />
            {page.map((s, i) => (
              <circle
                key={s.segment}
                cx={x(i)}
                cy={y(s)}
                r={5}
                fill={chartColor(i)}
                stroke="white"
                strokeWidth="1.5"
                onClick={() => open(s)}
              >
                <title>
                  {label(s)} · {show(s)}
                </title>
              </circle>
            ))}
          </svg>
        )}
        <div className="analytics-categories">
          {page.map((item, i) => (
            <button type="button" key={item.segment} onClick={() => open(item)}>
              {type !== 'BAR' && <i aria-hidden style={{ backgroundColor: chartColor(i) }} />}
              <span>{label(item)}</span>
              {type === 'BAR' && (
                <span className="analytics-bar" aria-hidden>
                  <span style={{ width: (100 * item.value) / max + '%' }} />
                </span>
              )}
              <strong>{show(item)}</strong>
            </button>
          ))}
          {type === 'PIE' && items.length > perPage && (
            <p className="muted small">
              {t('rest')} · {(sum - page.reduce((acc, r) => acc + r.value, 0)).toLocaleString(locale)}
            </p>
          )}
        </div>
      </div>
      <Pager name={t('groupPage')} first={start} size={perPage} total={items.length} change={change} />
    </>
  )
}
export function CustomChart({
  custom,
  type,
  choose,
  compact = false,
}: {
  custom: CustomResult
  type: Shape
  choose: Action
  compact?: boolean
}) {
  const { locale } = useLocale()
  const t = useText(analyticsText)
  const label = (row: Bucket) => row.labels.map((v) => v ?? t('missingLabel')).join(' · ')
  const summary = type === 'NUMBER'
  return (
    <div className="custom-chart">
      {(!compact || summary) && (
        <button
          type="button"
          className={'analytics-total' + (summary ? ' analytics-number' : '')}
          disabled={!custom.count}
          onClick={() => choose({ segment: 'ALL', label: t('ALL') })}
        >
          <span>{t(custom.metric)}</span>
          <strong>{custom.total.toLocaleString(locale)}</strong>
        </button>
      )}
      {!summary &&
        (!custom.segments.length ? (
          <p className="small muted">{t('noneFound')}</p>
        ) : type === 'MATRIX' ? (
          <Matrix custom={custom} choose={choose} />
        ) : (
          <Series type={type} items={custom.segments} label={label} choose={choose} />
        ))}
      {custom.multivalued && <p className="small muted">{t('MULTIVALUED')}</p>}
    </div>
  )
}
