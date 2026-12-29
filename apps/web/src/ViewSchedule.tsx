import { useLayoutEffect, useRef, useState, type PointerEvent, type CSSProperties } from 'react'
import { useLocation } from 'react-router-dom'
import {
  ArrowUpRight, CalendarRange, Check, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Package,
} from 'lucide-react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { ViewIssue, ViewLayer, ViewLayout } from '../../../packages/contracts/src/views.js'
import { useCommand, useInvalidate, useSite } from './work-context'
import { useLocale, useText } from './locale'
import { viewText } from './view-text'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { IssueLink } from './issue-context'
import { StatusIcon, TypeIcon } from './IssueParts'
import { statusTone } from './issue-model'
import {
  adjust,
  interval,
  bounds,
  lanes,
  dayLabel,
  addDays as dayPlus,
  type DateCommand,
  type Interval,
} from './view-dates'

type Props = {
  project: ProjectDetail
  kind: 'CALENDAR' | 'TIMELINE'
  days: string[]
  date: string
  today: string
  rows: ViewIssue[]
  total: number
  layout: ViewLayout
  layers: ViewLayer[]
}
type Draft = { issue: ViewIssue; dates: Interval }
type Drag = {
  issue: ViewIssue
  origin: string
  command: DateCommand
  x: number
  y: number
  pointer: number
  active: boolean
}
type Bar = { id: string; first: string; last: string; issue?: ViewIssue; layer?: ViewLayer }

function ScheduleLabel({ bar }: { bar: Bar }) {
  const { locale } = useLocale()
  const { issue, layer, first, last } = bar
  const short = (day: string) => dayLabel(day, locale, { day: 'numeric', month: 'short' })
  const dates = first === last ? short(first) : short(first) + ' – ' + short(last)
  if (issue)
    return (
      <IssueLink issueKey={issue.key} className="schedule-label" title={issue.summary + ' · ' + dates}>
        <span className="schedule-label-meta">
          <TypeIcon type={issue.type} />
          <span className="truncate">{issue.key}</span>
          <span className="schedule-label-date truncate">{dates}</span>
        </span>
        <span className="schedule-label-name truncate">{issue.summary}</span>
      </IssueLink>
    )
  if (!layer) return null
  const Icon = layer.kind === 'RELEASE' ? Package : CalendarRange
  return (
    <div className="schedule-label" title={layer.name + ' · ' + dates}>
      <span className="schedule-label-meta">
        <Icon size={15} aria-hidden />
        <span className="truncate">{dates}</span>
      </span>
      <span className="schedule-label-name truncate">{layer.name}</span>
    </div>
  )
}
const position = (start: number, span: number, row = 0): CSSProperties => ({
  gridColumn: start + 1 + ' / span ' + span,
  gridRow: row + 1,
})
function dateAtPoint(root: HTMLElement, x: number, y: number, days: string[]) {
  for (const track of root.querySelectorAll<HTMLElement>('[data-track]')) {
    const rect = track.getBoundingClientRect()
    if (y < rect.top || y >= rect.bottom || x < rect.left || x >= rect.right) continue
    if (x < (root.querySelector('.timeline-labels')?.getBoundingClientRect().right ?? rect.left)) continue
    const index = Math.floor(((x - rect.left) / rect.width) * Number(track.dataset.count))
    return days[index + Number(track.dataset.track)]
  }
}

function DateForm({
  draft,
  save,
  close,
  busy,
  error,
}: {
  draft: Draft
  save: (d: Draft) => void
  close: () => void
  busy: boolean
  error: unknown
}) {
  const t = useText(viewText)
  const [dates, setDates] = useState(draft.dates)
  const first = interval(dates)?.first
  const shift = (delta: number) => {
    if (first) setDates(adjust(dates, 'shift', first, dayPlus(first, delta)))
  }
  return (
    <Dialog title={t('dates') + ' · ' + draft.issue.key} size="small" busy={busy} onClose={close}>
      <form
        className="dialog-form schedule-edit"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy) save({ ...draft, dates })
        }}
      >
        <strong>{draft.issue.summary}</strong>
        <div className="view-pair">
          <label className="field">
            {t('start_date')}
            <input
              type="date"
              className="control"
              value={dates.start_date ?? ''}
              max={dates.due_date ?? undefined}
              onChange={(e) => setDates({ ...dates, start_date: e.target.value || null })}
            />
          </label>
          <label className="field">
            {t('due_date')}
            <input
              type="date"
              className="control"
              value={dates.due_date ?? ''}
              min={dates.start_date ?? undefined}
              onChange={(e) => setDates({ ...dates, due_date: e.target.value || null })}
            />
          </label>
        </div>
        {first && (
          <div className="view-panel">
            <button type="button" className="button compact" onClick={() => shift(-1)}>
              <ChevronLeft size={14} />
              {t('minus')}
            </button>
            <button type="button" className="button compact" onClick={() => shift(1)}>
              {t('one')}
              <ChevronRight size={14} />
            </button>
          </div>
        )}
        {error != null && <Problem reason={error} />}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={busy} />
          <Submit busy={busy} icon={Check}>
            {t('apply')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export default function ViewSchedule({ project, kind, days, date, today, rows, layers, total }: Props) {
  const t = useText(viewText),
    { locale } = useLocale()
  const { notify } = useSite()
  const invalidate = useInvalidate()
  const writable = project.permissions.includes('issue.edit')
  const calendar = kind === 'CALENDAR'
  const [draft, edit] = useState<Draft | null>(null)
  const [hover, highlight] = useState<string>()
  const root = useRef<HTMLDivElement>(null)
  const { key: locationKey } = useLocation()
  useLayoutEffect(() => {
    const scroll = root.current?.querySelector<HTMLElement>('.date-scroll')
    const selected = scroll?.querySelector<HTMLElement>('[data-day="' + date + '"]')
    if (!scroll || !selected) return
    const sticky = scroll.querySelector('.timeline-labels')?.getBoundingClientRect().width ?? 0
    const pane = scroll.getBoundingClientRect(),
      target = selected.getBoundingClientRect()
    const inset = parseFloat(getComputedStyle(scroll).getPropertyValue('--grip-room')) || 0
    const start = pane.left + scroll.clientLeft + sticky + inset
    const width = scroll.clientWidth - sticky - 2 * inset
    const availableDays = Math.max(1, Math.floor(width / target.width))
    if (target.right > start + width || target.left < start || (sticky && width < 350)) {
      scroll.scrollLeft += target.left - start - target.width * Math.floor((availableDays - 1) / 2)
    }
  }, [date, locationKey])
  const gesture = useRef<Drag | null>(null)
  const suppress = useRef(false)
  const save = useCommand(async () => {
    edit(null)
    notify(t('changed'))
    await invalidate('/views/', '/search', '/issues/', '/boards/', '/home', '/reports')
  })
  function commit({ issue, dates }: Draft) {
    if (dates.start_date === issue.start_date && dates.due_date === issue.due_date) {
      edit(null)
      return
    }
    if (!save.isPending)
      save.mutate({
        path: '/issues/' + issue.id,
        options: { method: 'PATCH', version: issue.version, body: dates },
      })
  }
  function begin(e: PointerEvent<HTMLElement>, issue: ViewIssue, command: DateCommand) {
    if (!writable || e.button !== 0 || !e.isPrimary || save.isPending) return
    const origin = dateAtPoint(root.current!, e.clientX, e.clientY, days) ?? ''
    if (!origin && command !== 'schedule') return
    suppress.current = false
    e.currentTarget.setPointerCapture(e.pointerId)
    gesture.current = {
      issue,
      origin,
      command,
      x: e.clientX,
      y: e.clientY,
      pointer: e.pointerId,
      active: false,
    }
  }
  function track(e: PointerEvent<HTMLElement>, end = false) {
    const drag = gesture.current
    if (!drag || e.pointerId !== drag.pointer) return
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 5) drag.active = true
    if (end) gesture.current = null
    if (!drag.active) return
    suppress.current = true
    const day = dateAtPoint(root.current!, e.clientX, e.clientY, days)
    highlight(end ? undefined : day)
    if (end && day) commit({ issue: drag.issue, dates: adjust(drag.issue, drag.command, drag.origin, day) })
  }
  function cancel() {
    gesture.current = null
    highlight(undefined)
  }
  function handle(issue: ViewIssue, command: DateCommand) {
    return {
      'aria-label': t(command) + ' · ' + issue.key + ' · ' + issue.summary,
      disabled: !writable || save.isPending,
      onPointerDown: (e: PointerEvent<HTMLButtonElement>) => begin(e, issue, command),
      onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
        if (suppress.current && e.detail !== 0) {
          suppress.current = false
          return
        }
        save.reset()
        edit({ issue, dates: { start_date: issue.start_date, due_date: issue.due_date } })
      },
    }
  }
  const bars: Bar[] = [
    ...layers.map((layer) => ({ first: layer.from, last: layer.to, id: layer.id, layer })),
    ...rows.flatMap((issue) => {
      const dates = interval(issue)
      return dates ? [{ ...dates, id: issue.id, issue }] : []
    }),
  ]
  const free = rows.filter((r) => !r.start_date && !r.due_date)
  const dayClass = (d: string) =>
    'date-cell' +
    (d === today ? ' date-current' : '') +
    (d === date ? ' date-focus' : '') +
    (calendar && d.slice(0, 7) !== date.slice(0, 7) ? ' date-outside' : '') +
    (d === hover ? ' date-hover' : '') +
    ([0, 6].includes(new Date(d).getUTCDay()) ? ' date-weekend' : '')
  function show(bar: Bar, style: CSSProperties, edges = false) {
    const { id, layer, issue, first, last } = bar
    if (layer) {
      const Icon = layer.kind === 'RELEASE' ? Package : CalendarRange
      return (
        <div
          className={'date-strip date-layer layer-' + layer.kind}
          key={id}
          style={style}
          title={layer.name + ' · ' + first + ' – ' + last}
        >
          <Icon size={14} aria-hidden />
          <span className="layer-caption truncate">
            {t(layer.kind === 'RELEASE' ? 'releases' : 'sprints')} · {layer.name}
          </span>
        </div>
      )
    }
    if (!issue) return null
    const title = issue.key + ' · ' + issue.summary + ' · ' + first + (first === last ? '' : ' – ' + last)
    return (
      <div
        key={id}
        style={style}
        data-issue={issue.key}
        data-start={first}
        data-end={last}
        className={'date-strip strip-' + issue.status.category}
        title={title}
      >
        {edges && writable && first >= days[0]! && (
          <button className="date-grip" title={t('start')} {...handle(issue, 'start')} />
        )}
        <button className="strip-body truncate" {...handle(issue, 'shift')}>
          <span className="strip-caption">{issue.key}{calendar ? ' · ' + issue.summary : ''}</span>
          {calendar
            ? <span className="strip-number" aria-hidden>#{issue.key.split('-').at(-1)}</span>
            : <span className="strip-marker"><StatusIcon tone={statusTone(issue.status)} size={14} /></span>}
        </button>
        {calendar && (
          <IssueLink issueKey={issue.key} label={issue.key} className="date-link">
            <ArrowUpRight size={14} aria-hidden />
          </IssueLink>
        )}
        {edges && writable && last <= days.at(-1)! && (
          <button className="date-grip" title={t('end')} {...handle(issue, 'end')} />
        )}
      </div>
    )
  }
  return (
    <div
      ref={root}
      onPointerMove={(e) => track(e)}
      onPointerUp={(e) => track(e, true)}
      onPointerCancel={cancel}
      onKeyDown={(e) => {
        if (e.key === 'Escape') cancel()
      }}
      className="schedule-work"
    >
      <div className="schedule-hint small">
        <span className="schedule-total">
          {t('all')} <strong>{rows.length}{rows.length < total ? ' / ' + total : ''}</strong>
        </span>
        {writable && (
          <details className="schedule-guide">
            <summary><CircleHelp size={15} aria-hidden />{t('dates')}<ChevronDown size={14} aria-hidden /></summary>
            <p>{t('tip')} {!calendar && t('resize')}</p>
          </details>
        )}
      </div>
      {save.isError && !draft && <Problem reason={save.error} />}
      <div className={'schedule-layout' + (free.length ? ' with-backlog' : '')}>
        <div className="date-scroll" tabIndex={0} role="region" aria-label={t('dates')}>
          {calendar ? (
            <div className="calendar-grid">
              <div className="calendar-labels">
                {days.slice(0, 7).map((d) => (
                  <div key={d}>{dayLabel(d, locale, { weekday: 'short' })}</div>
                ))}
              </div>
              {Array.from({ length: days.length / 7 }, (_, n) => {
                const week = days.slice(n * 7, n * 7 + 7)
                const slots = lanes(bars, week[0]!, 7)
                const lines = slots.reduce((max, r) => Math.max(max, r.row + 1), 2)
                return (
                  <div
                    key={week[0]}
                    className="date-week"
                    style={{ gridTemplateRows: 'var(--day-height) repeat(' + lines + ', var(--bar-height))' }}
                    data-track={n * 7}
                    data-count={7}
                  >
                    {week.map((d, i) => (
                      <div
                        key={d}
                        data-day={d}
                        className={dayClass(d)}
                        style={{ gridColumn: i + 1, gridRow: '1 / -1' }}
                      >
                        <time dateTime={d} aria-current={d === today ? 'date' : undefined}
                          title={dayLabel(d, locale, { dateStyle: 'full' })}>
                          {dayLabel(d, locale, { day: 'numeric' })}
                          {d.endsWith('-01') && <span> {dayLabel(d, locale, { month: 'short' })}</span>}
                        </time>
                      </div>
                    ))}
                    {slots.map((r) => show(r.item, position(r.start, r.span, r.row + 1)))}
                  </div>
                )
              })}
            </div>
          ) : (
            <Timeline days={days} today={today} bars={bars} dayClass={dayClass} show={show} />
          )}
        </div>
        {calendar && bars.length > 0 && (
          <div className="calendar-agenda">
            {bars.slice().sort((a, b) => a.first.localeCompare(b.first)).map((bar) => (
              <ScheduleLabel key={bar.id} bar={bar} />
            ))}
          </div>
        )}
        {!!free.length && (
          <aside className="date-unscheduled">
            <h3>
              {t('noDates')} · {free.length}
            </h3>
            {writable && <p className="muted small">{t('drop')}</p>}
            {free.map((r) => (
              <div key={r.id}>
                <IssueLink issueKey={r.key} label={r.key}><TypeIcon type={r.type} />{r.key}</IssueLink>
                <button {...handle(r, 'schedule')}>{r.summary}</button>
              </div>
            ))}
          </aside>
        )}
      </div>
      {draft && (
        <DateForm
          draft={draft}
          save={commit}
          close={() => {
            edit(null)
            save.reset()
          }}
          busy={save.isPending}
          error={save.error}
        />
      )}
    </div>
  )
}

function Timeline({
  days,
  today,
  bars,
  dayClass,
  show,
}: {
  days: string[]
  today: string
  bars: Bar[]
  dayClass: (d: string) => string
  show: (bar: Bar, style: CSSProperties, edges: boolean) => React.ReactNode
}) {
  const t = useText(viewText),
    { locale } = useLocale()
  const count = days.length
  const records = bars.flatMap((bar) => {
    const slot = bounds(bar.first, bar.last, days[0]!, count)
    return slot ? [{ bar, ...slot }] : []
  })
  const index = new Map(records.map((r, i) => [r.bar.id, { ...r, i }]))
  const edges = records.flatMap(
    (source, i) =>
      source.bar.issue?.blocks.flatMap((id) => {
        const target = index.get(id)
        return target?.bar.issue ? [{ from: source, to: target, i }] : []
      }) ?? [],
  )
  const grid = { gridTemplateColumns: 'repeat(' + count + ', minmax(0,1fr))' }
  const rowHeight = 54
  const height = records.length * rowHeight
  return (
    <div className="timeline-wrap" style={{ '--timeline-row': rowHeight + 'px' } as CSSProperties}>
      <div className="timeline-labels">
        <strong>{t('summary')}</strong>
        {records.map(({ bar }) => (
          <div key={bar.id}>
            <ScheduleLabel bar={bar} />
          </div>
        ))}
      </div>
      <div className="timeline-dates" data-track={0} data-count={count}>
        <div className="timeline-header" style={grid}>
          {days.map((d) => (
            <div key={d} className={dayClass(d)} data-day={d}>
              <time dateTime={d} aria-current={d === today ? 'date' : undefined}
                title={dayLabel(d, locale, { dateStyle: 'full' })}>
                {dayLabel(d, locale, { day: 'numeric' })}
              </time>
              <small>{dayLabel(d, locale, { month: 'short' }).replace('.', '')}</small>
            </div>
          ))}
        </div>
        <div className="timeline-body" style={grid}>
          {days.map((d, i) => (
            <div
              key={d}
              className={dayClass(d)}
              style={{ gridColumn: i + 1, gridRow: '1 / span ' + Math.max(1, records.length) }}
            />
          ))}
          {records.map(({ bar }, index) => (
            <div key={bar.id} className="timeline-row-line" aria-hidden
              style={{ gridColumn: '1 / -1', gridRow: index + 1 }} />
          ))}
          {records.map(({ bar, start, span }, index) => show(bar, position(start, span, index), true))}
          {edges.length > 0 && (
            <svg
              className="date-edges"
              viewBox={'0 0 ' + count * 40 + ' ' + height}
              preserveAspectRatio="none"
              role="img"
              aria-label={t('blocks')}
            >
              {edges.map(({ from, to, i }) => {
                const x = (from.end + 1) * 40 - 4,
                  y = (i + 0.5) * rowHeight,
                  end = to.start * 40 + 4,
                  dy = (to.i + 0.5) * rowHeight
                const mid = y + (dy > y ? 1 : -1) * (rowHeight / 2 - 1)
                return (
                  <g key={from.bar.id + to.bar.id}>
                    <title>{from.bar.issue!.key + ' ' + t('blocks') + ' ' + to.bar.issue!.key}</title>
                    <path d={`M ${x} ${y} h 6 V ${mid} H ${Math.max(1, end - 6)} V ${dy} H ${end}`} />
                    <path className="date-tip" d={`M ${end} ${dy} l -5 -4 v 8 z`} />
                  </g>
                )
              })}
            </svg>
          )}
        </div>
      </div>
      {!records.length && <span className="schedule-empty muted">{t('empty')}</span>}
      {edges.length > 0 && (
        <div className="date-relations small">
          {edges.map(({ from, to }) => (
            <span key={from.bar.id + to.bar.id}>
              <IssueLink issueKey={from.bar.issue!.key}>{from.bar.issue!.key}</IssueLink>{' '}
              {t('blocks').toLowerCase()}{' '}
              <IssueLink issueKey={to.bar.issue!.key}>{to.bar.issue!.key}</IssueLink>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
