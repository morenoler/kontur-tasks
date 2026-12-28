import { readFileSync } from 'node:fs'
import { escapeHtml as h } from '../release/acceptance-records.js'
import type { AvailabilitySummary } from './month.js'
import type { stages, Observation } from './probe.js'

const names: Record<(typeof stages)[number], string> = {
  login: 'Вход',
  read: 'Чтение проекта',
  write: 'Запись',
  verify: 'Контрольное чтение',
}
const reasons: Record<NonNullable<Observation['error']>['reason'], string> = {
  network: 'нет соединения',
  status: 'неожиданный код ответа',
  timeout: 'истекло время ожидания',
  response: 'неверный формат ответа',
  identity: 'неверная учётная запись или роль',
  project: 'неверный или архивный проект',
  mismatch: 'запись не подтверждена',
}
const states = {
  passed: 'Цель достигнута',
  failed: 'Цель не достигнута',
  incomplete: 'Неполные данные',
  in_progress: 'Месяц продолжается',
}
const num = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 4 })
const n = (count: number) => num.format(count)
const ms = (value: number | null) => (value === null ? '—' : n(value) + ' мс')

function calendar(days: AvailabilitySummary['days']) {
  return days
    .map((day) => {
      const state = day.failed ? 'error' : day.missing ? 'gap' : day.pending ? 'pending' : 'good'
      const counts = [
        day.failed && 'Сбоев ' + n(day.failed),
        day.missing && 'Пропусков ' + n(day.missing),
        day.pending && 'Осталось ' + n(day.pending),
      ].filter(Boolean)
      const summary = counts.length ? counts.join(' · ') : 'Без сбоев'
      const date = new Date(day.date + 'T00:00Z').toLocaleDateString('ru-RU', {
        weekday: 'short',
        day: '2-digit',
        month: 'short',
        timeZone: 'UTC',
      })
      return `<li class="${state}">
        <time datetime="${day.date}">${h(date)}</time><strong>${summary}</strong>
        <span>Успешно ${n(day.ok)} из ${n(day.total)}</span>
        ${day.duration_p95_ms === null ? '' : `<span>p95 ${ms(day.duration_p95_ms)}</span>`}
    </li>`
    })
    .join('')
}

export function availabilityPage(result: AvailabilitySummary) {
  const { month, time_zone: zone, status, minutes, intervals } = result
  const clock = new Intl.DateTimeFormat('ru-RU', {
    timeZone: zone,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'shortOffset',
  })
  const time = (value: string) => h(clock.format(new Date(value)))
  const start = new Date(result.start)
  const title = start.toLocaleDateString('ru-RU', { timeZone: zone, month: 'long', year: 'numeric' })
  const success = result.observed_success_percent
  const subtitle = minutes.pending
    ? 'Итог появится после окончания месяца при наличии всех проверок.'
    : minutes.missing
      ? 'Пропуски не позволяют подтвердить итог месяца.'
      : 'Проверены все минуты месяца.'
  const gaps = [...intervals].sort((a, b) => b.minutes - a.minutes).slice(0, 8)
  const longest = gaps
    .map((item) => {
      const failure = item.first_error
      const problem = failure
        ? names[failure.stage] +
          ' · ' +
          reasons[failure.reason] +
          (failure.status ? ' · HTTP ' + failure.status : '')
        : 'Нет данных'
      return `<li>
        <span>${time(item.start)} — ${time(item.end)}</span>
        <strong class="${failure ? 'error' : 'gap'}">${n(item.minutes)} мин · ${problem}</strong>
        ${item.trace_id ? `<code>${h(item.trace_id)}</code>` : ''}
    </li>`
    })
    .join('')
  const day = ((new Date(month + '-01T00:00Z').getUTCDay() + 6) % 7) + 1
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Доступность сервиса · ${h(month)} · ${h(zone)}</title>
<style>${readFileSync(new URL('./view.css', import.meta.url), 'utf8')}</style>
</head>
<body>
<main>
  <header>
    <div class="meta">Контур задач · Q1-06</div>
    <h1>Доступность сервиса</h1>
    <p>${h(title)} · ${h(zone)}</p>
  </header>
  <section aria-labelledby="outcome" class="outcome ${status}">
    <div>
      <h2 id="outcome">${states[status]}</h2>
      <p>${subtitle}</p>
      <p>Цель за месяц — 99,9 %. Допустимо до ${n(result.allowed_failed_minutes)} минут сбоев.</p>
    </div>
    <div class="share">
      <b>${success === null ? '—' : n(success) + ' %'}</b>
      <span>${success === null ? 'Нет наблюдений' : 'Успешно среди измеренных минут'}</span>
    </div>
  </section>
  <dl class="stats">${[
    ['Успешно', minutes.ok],
    ['Сбои', minutes.failed],
    ['Пропуски', minutes.missing],
    ['Осталось', minutes.pending],
  ]
    .map(([label, value]) => `<div><dt>${label}, мин</dt><dd>${n(Number(value))}</dd></div>`)
    .join('')}</dl>
  <section aria-labelledby="timing">
    <h2 id="timing">Этапы проверки</h2>
    <p>Измерено ${n(result.measured_minutes)} из ${n(minutes.total)} минут. Время всей проверки по 95-му процентилю — ${ms(result.duration_p95_ms)}.</p>
    <table aria-labelledby="timing">
      <thead><tr><th scope="col">Этап</th><th scope="col">Попытки</th><th scope="col">Сбои</th><th scope="col">p95</th></tr></thead>
      <tbody>${result.steps.map((s) => `<tr><th scope="row">${names[s.stage]}</th><td>${n(s.attempts)}</td><td>${n(s.errors)}</td><td>${ms(s.duration_p95_ms)}</td></tr>`).join('')}</tbody>
    </table>
    ${result.logout_failures ? `<p class="error">Сбоев выхода из учётной записи — ${n(result.logout_failures)}. Проверьте незакрытые сессии. Выход учитывается отдельно.</p>` : ''}
  </section>
  ${
    gaps.length
      ? `<section aria-labelledby="trouble">
    <h2 id="trouble">Сбои и пропуски</h2>
    <p>Показаны самые длинные интервалы, всего ${n(intervals.length)}. Для каждого сбоя указана первая ошибка и её идентификатор. Все интервалы есть в summary.json.</p>
    <ul class="problems">${longest}</ul>
  </section>`
      : ''
  }
  <section aria-labelledby="calendar">
    <h2 id="calendar">По дням</h2>
    <p>Учитываются только завершённые минуты. Дни приведены в часовом поясе ${h(zone)}.</p>
    <ol class="days" style="--first:${day}">${calendar(result.days)}</ol>
  </section>
  <footer>Контур <code>${h(result.target)}</code><br>Отчёт сформирован ${time(result.generated_at)}. Правая граница интервала не включается.</footer>
</main>
</body></html>`
}
