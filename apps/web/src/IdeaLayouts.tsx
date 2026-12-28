import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, CalendarDays, Check, ThumbsUp } from 'lucide-react'
import type { Idea } from '../../../packages/contracts/src/ideas.js'
import {
  impacts,
  ideaStages,
  type DiscoveryLayout,
} from '../../../packages/contracts/src/discovery-options.js'
import { useLocale, useText } from './locale'
import { discoveryText } from './discovery-text'
import { decimalText } from './display-format'
import { effortBands, matrixGroups, timelineExtent } from './discovery-model'
import { StagePill } from './DiscoveryControls'

type ViewProps = { items: Idea[]; open: (item: Idea) => void }
export function RiceDetails({ item }: { item: Idea }) {
  const t = useText(discoveryText)
  const { locale } = useLocale()
  const values = [
    [t('reach'), item.reach],
    [t('effect'), item.impact],
    [t('confidence'), item.confidence_pct],
    [t('effort'), item.effort],
  ] as const
  return (
    <dl className="idea-factors">
      {values.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value === null ? '—' : value.toLocaleString(locale, { maximumFractionDigits: 6 })}</dd>
        </div>
      ))}
    </dl>
  )
}

function Score({ item }: { item: Idea }) {
  const t = useText(discoveryText)
  const { locale } = useLocale()
  return (
    <span className={'idea-rice' + (item.rice === null ? ' pending' : '')} title={t('formula')}>
      <span>RICE</span> <strong>{decimalText(item.rice_display, locale)}</strong>
    </span>
  )
}
function Votes({ item }: { item: Idea }) {
  const t = useText(discoveryText)
  return (
    <span className={'idea-votes' + (item.voted ? ' active' : '')}>
      <ThumbsUp size={14} aria-hidden />
      <span className="sr-only">{t('votes')}</span>
      {item.votes}
    </span>
  )
}

function Tile({ item, open }: { item: Idea; open: ViewProps['open'] }) {
  return (
    <button type="button" className="idea-tile" onClick={() => open(item)}>
      <span className="muted small">{item.type_name}</span>
      <strong>{item.title}</strong>
      <span className="svc-between">
        <Score item={item} />
        <Votes item={item} />
      </span>
    </button>
  )
}

const shortBand = { light: 'bandLight', medium: 'bandMedium', heavy: 'bandHeavy' } as const
type Selection = { impact: number; band: (typeof effortBands)[number] }

function Matrix({ items, open }: ViewProps) {
  const t = useText(discoveryText)
  const { locale } = useLocale()
  const region = useRef<HTMLDivElement>(null)
  const activeButton = useRef<HTMLButtonElement>(null)
  const results = useId()
  const [compact, setCompact] = useState(false)
  const [choice, choose] = useState<Selection | null>(null)
  const { missing, placed, groups } = matrixGroups(items)
  const selected = choice && groups.get(choice.impact + '/' + choice.band)
  const visible = selected || placed
  const label = (impact: number, band: Selection['band']) =>
    t('effect') + ' ' + impact.toLocaleString(locale) + ' · ' + t(band)
  useLayoutEffect(() => {
    const element = region.current!
    const measure = () => setCompact(element.clientWidth < 745)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return (
    <div className="svc-stack idea-matrix-layout">
      <p className="muted small">{t(compact ? 'matrixCompact' : 'matrixHint')}</p>
      <div
        ref={region}
        className="idea-scroll"
        tabIndex={compact ? undefined : 0}
        role="region"
        aria-label={t('MATRIX')}
      >
        <table className={'idea-matrix' + (compact ? ' is-compact' : '')}>
          <thead>
            <tr>
              <th scope="col">
                <ArrowUp aria-hidden size={14} />
                {t('effect')}
              </th>
              {effortBands.map((band) => (
                <th key={band} scope="col" aria-label={t(band)}>
                  {t(compact ? shortBand[band] : band)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...impacts].reverse().map((impact) => (
              <tr key={impact}>
                <th scope="row">{impact.toLocaleString(locale)}</th>
                {effortBands.map((band) => {
                  const group = groups.get(impact + '/' + band)
                  const active = choice?.impact === impact && choice.band === band
                  return (
                    <td key={band}>
                      {compact ? (
                        group ? (
                          <button
                            ref={active ? activeButton : undefined}
                            type="button"
                            className="idea-matrix-count"
                            aria-pressed={active}
                            aria-controls={results}
                            aria-label={label(impact, band) + ' · ' + t('matrixCount') + ' ' + group.length}
                            onClick={() => choose(active ? null : { impact, band })}
                          >
                            {active && <Check size={14} aria-hidden />}
                            {group.length}
                          </button>
                        ) : (
                          <span className="muted">0</span>
                        )
                      ) : (
                        group?.map((item) => <Tile key={item.id} item={item} open={open} />)
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {compact && !!placed.length && (
        <section className="svc-stack" id={results}>
          <div className="svc-between">
            <h2 aria-live="polite" aria-atomic="true">
              {choice && selected ? label(choice.impact, choice.band) : t('scoredIdeas')} · {visible.length}
            </h2>
            {selected && (
              <button
                type="button"
                className="button plain compact"
                onClick={() => {
                  activeButton.current?.focus()
                  choose(null)
                }}
              >
                {t('matrixReset')}
              </button>
            )}
          </div>
          <div className="idea-cards">
            {visible.map((item) => (
              <Tile key={item.id} item={item} open={open} />
            ))}
          </div>
        </section>
      )}
      {!!missing.length && (
        <section className="svc-stack">
          <h2>{t('unplaced')}</h2>
          <div className="idea-cards">
            {missing.map((item) => (
              <Tile key={item.id} item={item} open={open} />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

function Timeline({ items, open }: ViewProps) {
  const t = useText(discoveryText)
  const { locale } = useLocale()
  const span = timelineExtent(items)
  const format = new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
  const label = (value: string | null) => (value ? format.format(new Date(value + 'T00:00:00Z')) : '…')
  return (
    <div className="idea-timeline bordered">
      {span && (
        <div className="idea-range">
          <span>{t('TIMELINE')}</span>
          <div className="svc-between">
            <time dateTime={span.start}>{label(span.start)}</time>
            <time dateTime={span.end}>{label(span.end)}</time>
          </div>
        </div>
      )}
      {items.map((item) => {
        const position = span?.position(item)
        return (
          <button type="button" className="idea-period" key={item.id} onClick={() => open(item)}>
            <span>
              <span className="small muted">{item.project_key}</span> <strong>{item.title}</strong>
            </span>
            <span className="idea-dates">
              <span className="small">
                <CalendarDays size={14} aria-hidden />
                {position ? label(item.start_date) + ' – ' + label(item.end_date) : t('noDates')}
              </span>
              {position && (
                <span className="idea-track" aria-hidden>
                  <span style={position} className={'is-' + item.stage} />
                </span>
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}

export default function IdeaLayouts({ items, open, layout }: ViewProps & { layout: DiscoveryLayout }) {
  const t = useText(discoveryText)
  if (layout === 'MATRIX') return <Matrix items={items} open={open} />
  if (layout === 'TIMELINE') return <Timeline items={items} open={open} />
  if (layout === 'STAGES')
    return (
      <div className="idea-scroll idea-stages" tabIndex={0} role="region" aria-label={t(layout)}>
        {ideaStages.map((stage) => {
          const group = items.filter((i) => i.stage === stage)
          return (
            <section key={stage}>
              <h2>
                <StagePill stage={stage} /> <span className="small">{group.length}</span>
              </h2>
              {group.length ? (
                group.map((item) => <Tile key={item.id} item={item} open={open} />)
              ) : (
                <p className="small muted">{t('stageEmpty')}</p>
              )}
            </section>
          )
        })}
      </div>
    )
  return (
    <ul className="idea-list">
      {items.map((item) => (
        <li key={item.id}>
          <button className="idea-main" type="button" onClick={() => open(item)}>
            <span className="small muted">
              {item.type_name} · {item.owner?.name ?? t('unavailable')}
            </span>
            <strong>{item.title}</strong>
          </button>
          <div className="idea-meta">
            <StagePill stage={item.stage} />
            <span>
              {t('rank')} {item.rank_value}
            </span>
            <Votes item={item} />
          </div>
          <RiceDetails item={item} />
          <Score item={item} />
        </li>
      ))}
    </ul>
  )
}
