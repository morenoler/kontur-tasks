import { calendarDay, type DayValue } from './display-format'
import { useLocale } from './locale'

export function DayStamp({ day, empty = '—' }: { day: DayValue; empty?: string }) {
  const { locale } = useLocale()
  const text = calendarDay(day, locale, empty)
  if (!day || text === empty) return <>{empty}</>
  return <time dateTime={day}>{text}</time>
}

export function DateSpan({
  start,
  end,
  empty,
  separator = ' – ',
}: {
  start: DayValue
  end: DayValue
  empty?: string
  separator?: string
}) {
  return (
    <>
      <DayStamp day={start} empty={empty} />
      {separator}
      <DayStamp day={end} empty={empty} />
    </>
  )
}
