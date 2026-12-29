import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Issue } from '../../../packages/contracts/src/types.js'
import { calendarStep, moveMonth } from './home-dates'
import { homeText } from './home-text'
import { issueText } from './issue-text'
import { useLocale, useText } from './locale'
import { dayLabel, firstFocus, lastFocus, monthDays, monthStart } from './view-dates'

type Props = {
  issues: Issue[]
  selected: string | null
  today: string
  choose: (value: string) => void
}

export function DueCalendar({ issues, selected, today, choose }: Props) {
  const t = useText(homeText)
  const task = useText(issueText)
  const { locale } = useLocale()
  const lang = locale === 'ru' ? 'ru-RU' : 'en-GB'
  const hint = useId()
  const [cursor, setCursor] = useState(selected ?? today)
  useLayoutEffect(() => {
    if (selected) setCursor(selected)
  }, [selected])
  const month = monthStart(cursor)
  const days = monthDays(month)
  const counts = new Map<string, number>()
  for (const { due_date: date } of issues) {
    if (date) counts.set(date, (counts.get(date) ?? 0) + 1)
  }
  const active = useRef<HTMLButtonElement>(null)
  const keyboard = useRef(false)
  useLayoutEffect(() => {
    if (keyboard.current) active.current?.focus()
    keyboard.current = false
  }, [cursor])

  function navigate(event: KeyboardEvent<HTMLButtonElement>, day: string) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const next = calendarStep(day, event.key)
    if (!next) return
    event.preventDefault()
    if (next === cursor) return
    keyboard.current = true
    setCursor(next)
  }

  return <section className="home-calendar" aria-label={t('calendar')}>
    <header>
      <h2 aria-live="polite">{dayLabel(month, lang, { month: 'long', year: 'numeric' })}</h2>
      <button type="button" className="icon-button" disabled={month === firstFocus}
        aria-label={t('previous')} title={t('previous')} onClick={() => setCursor(moveMonth(cursor, -1))}>
        <ChevronLeft size={17} aria-hidden />
      </button>
      <button type="button" className="icon-button" disabled={month === monthStart(lastFocus)}
        aria-label={t('next')} title={t('next')} onClick={() => setCursor(moveMonth(cursor, 1))}>
        <ChevronRight size={17} aria-hidden />
      </button>
    </header>
    <div className="home-days" role="group" aria-label={t('chooseDay')} aria-describedby={hint}>
      {days.slice(0, 7).map(day => <span key={day} aria-hidden>
        {dayLabel(day, lang, { weekday: 'short' })}
      </span>)}
      {days.map(day => {
        const count = counts.get(day)
        const label = dayLabel(day, lang, { dateStyle: 'full' }) +
          (count ? '. ' + t('dueCount') + ' ' + count : '')
        return <button type="button" key={day} ref={day === cursor ? active : undefined}
          tabIndex={day === cursor ? 0 : -1} data-day={day} data-other={monthStart(day) !== month || undefined}
          disabled={day < firstFocus || day > lastFocus} data-due={count} aria-pressed={day === selected}
          aria-current={day === today ? 'date' : undefined} aria-label={label} title={label}
          onKeyDown={event => navigate(event, day)} onClick={() => {
            setCursor(day)
            choose(day === selected ? 'all' : day)
          }}>
          {Number(day.slice(-2))}
        </button>
      })}
    </div>
    <footer>
      <span className="muted" id={hint}>{t('dayHint')}</span>
      <button type="button" className="text-action" onClick={() => {
        setCursor(today)
        choose('today')
      }}>{task('today')}</button>
    </footer>
  </section>
}
