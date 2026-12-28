// A calendar day has no offset. Pin its presentation to UTC in every browser,
// including on a user device west of UTC and on a daylight-saving boundary.
const options = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' } as const
const formats = {
  ru: new Intl.DateTimeFormat('ru-RU', options),
  en: new Intl.DateTimeFormat('en-GB', options),
}
const axisOptions = { month: '2-digit', day: '2-digit', timeZone: 'UTC' } as const
const axes = {
  ru: new Intl.DateTimeFormat('ru-RU', axisOptions),
  en: new Intl.DateTimeFormat('en-GB', axisOptions),
}
export type DayValue = string | null | undefined

function parsedDay(value: DayValue) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null
}

export function axisDay(value: DayValue, locale: string) {
  const day = parsedDay(value)
  return day ? axes[locale === 'ru' ? 'ru' : 'en'].format(day) : '—'
}

export function calendarDay(value: DayValue, locale: string, empty = '—') {
  const day = parsedDay(value)
  return day ? formats[locale === 'ru' ? 'ru' : 'en'].format(day) : empty
}

export function calendarPeriod(start: DayValue, end: DayValue, locale: string) {
  return calendarDay(start, locale) + ' – ' + calendarDay(end, locale)
}

// The API supplies decimal strings with an explicit scale. A conversion to
// Number would drop significant trailing zeroes or round large amounts.
export const decimalText = (value: string | null, locale: string) =>
  value === null ? '—' : locale === 'ru' ? value.replace('.', ',') : value
