import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Checkout } from '../checkout.js'
import { selectStories, type Story } from '../journeys.js'
import { states } from '../spec-index.js'
import {
  adapterRows,
  day,
  escapeHtml as h,
  hashTag,
  readDescriptions,
  record,
  stateLabel,
} from './acceptance-records.js'
import type { checkReports } from './manifest.js'
import type { Receipt } from './receipt.js'
import type { collectEvidence } from './report.js'

type Results = Awaited<ReturnType<typeof collectEvidence>>
type Smoke = ReturnType<typeof checkReports>['smoke']

// Re-render on receipt, independent of the locale, time zone and OS.
function number(n: number) {
  return String(n)
    .replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f')
    .replace('.', ',')
}
function time(ms: number) {
  return number(ms) + ' мс'
}
function tile(label: string, data: { passed: number; total: number }) {
  return `<div class="tile"><div>${label}</div><b>${data.passed}</b> <span>из ${data.total}</span><progress aria-label="${label}" value="${data.passed}" max="${data.total}"></progress></div>`
}
function source(revision: string, at: string, checkout: Checkout) {
  const current = checkout.revision === revision && checkout.dirty === false
  return `<span class="source">${day(at)} · ${hashTag(revision)} · ${current ? 'эта версия' : 'отдельный прогон'}</span>`
}

const stories: Record<Story, string> = {
  'AC-Q2-01': 'Роли и доступ к задаче',
  'AC-Q2-02': 'Заявка и согласование',
  'AC-Q2-03': 'Спринт и релиз',
  'AC-Q2-04': 'Сценарии плана',
  'AC-Q2-05': 'Выдача актива',
  'AC-Q2-06': 'Инцидент и изменение',
  'AC-Q2-07': 'Отзыв, идея и реализация',
  'AC-Q2-08': 'Помощник и передача диалога',
}

const metrics: Record<string, string> = {
  card: 'Карточка',
  list: 'Список',
  board: 'Доска',
  search: 'Поиск',
  report: 'Отчёт',
  edit: 'Изменение',
  sse: 'Обновление SSE',
}
const browserName = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' }

function receiptPanel({ producer, receiver, journeys }: Receipt) {
  const clock = (value: string) => day(value) + ' · ' + new Date(value).toISOString().slice(11, 19) + ' UTC'
  const baseline = producer.physical_recovery
  const tests = journeys.tests
    .map(({ story, name, duration_ms: times }) => {
      const elapsed = journeys.runs
        .map(({ browser }) => {
          const show = (viewport: 'desktop' | 'mobile') => time(times[viewport][browser]!)
          return `<li><span>${browserName[browser]}</span><b>${show('desktop')} / ${show('mobile')}</b></li>`
        })
        .join('')
      return `<details class="timing"><summary>${h(name)}</summary>
      <p class="small">Время выполнения теста, сначала настольный экран, затем мобильный</p>
      <ul class="facts">${elapsed}</ul><a href="#${h(story)}">Открыть критерий ${h(story)}</a></details>`
    })
    .join('')
  const runs = journeys.runs
    .map(
      ({ browser, finished_at, passed }) =>
        `<li><span>${browserName[browser]} · ${passed} проверок</span><b>${clock(finished_at)}</b></li>`,
    )
    .join('')
  return `<article class="panel physical" aria-labelledby="replay">
    <h3 id="replay">Повторная проверка комплекта</h3>
    <p>На образах ${h(journeys.delivery.platform)} повторно проверены HTTPS, API, фоновый процесс и восстановление. Пройдено проверок поставки — ${receiver.checks.length}. На этих же образах выполнены истории Q2.</p>
    <p class="small">Для почты, антивируса и модели использовались тестовые сервисы. Для AC-Q3-02 нужен протокол другого исполнителя на чистой машине.</p>
    <h4>Окончание проверок</h4>
    <ul class="facts"><li><span>Исходная поставка</span><b>${clock(producer.finished_at)}</b></li>
      <li><span>Повторная проверка поставки</span><b>${clock(receiver.finished_at)}</b></li>${runs}</ul>
    <details><summary>Контрольная сумма и исходный замер</summary>
      <code>images.tar · SHA-256 · ${h(journeys.delivery.archive_sha256)}</code>
      <p>При сборке RPO составил ${time(baseline.rpo_ms)}, RTO — ${time(baseline.rto_ms)}. В разделе восстановления на момент времени приведён повторный замер.</p>
    </details>
    <h4>Сценарии Q2 на образах поставки</h4>
    <p class="small">Длительность сценария включает действия в браузере и ожидание событий. Задержки запросов приведены в разделе нагрузки.</p>
    ${tests}
    </article>`
}

function measurements(
  { load: l, journeys: original, restore: r }: Results,
  checkout: Checkout,
  smoke?: Smoke,
  replay?: Receipt,
) {
  const j = replay
    ? {
        revision: replay.receiver.revision,
        web_sha256: replay.journeys.web_sha256,
        runs: replay.journeys.runs,
        stories: selectStories().length,
        passed: replay.journeys.runs.reduce((count, run) => count + run.passed, 0),
      }
    : original
  const p = smoke?.physical_recovery
  const runtimes = j.runs.map((run) => `<li><span>${h(run.browser)}</span><b>${run.passed}</b></li>`).join('')
  const values = Object.entries(l.p95_ms)
    .map(
      ([key, val]) =>
        `<li><span>${h(metrics[key] ?? key)}</span><b>${val === null ? 'Нет данных' : time(val)}</b></li>`,
    )
    .join('')
  const generator =
    l.generator === 'Node child process on API host, loopback HTTP'
      ? 'Генератор на том же компьютере'
      : h(l.generator)
  return `<section aria-labelledby="metrics">
    <h2 id="metrics">Результаты проверок</h2>
    <div class="measures">
      <article class="panel"><h3>Истории Q2</h3>${source(j.revision, j.runs[0]!.started_at, checkout)}
        <p>Пройдено проверок — <strong>${j.passed}</strong>. Охвачено историй — ${j.stories}. Проверены настольный и мобильный экраны.</p>
        <ul class="facts">${runtimes}</ul>
        <details class="stories"><summary>Проверенные истории</summary>
          <ol>${selectStories()
            .map((id) => `<li><a href="#${id}">${id} · ${h(stories[id])}</a></li>`)
            .join('')}</ol>
          <p class="small">Для последней истории проверены два сценария.</p>
        </details>
        <details><summary>Сборка клиента</summary><code>SHA-256 · ${h(j.web_sha256)}</code></details>
      </article>
      <article class="panel"><h3>Восстановление из копии</h3>${source(r.revision, r.finished_at, checkout)}
        <p>Сверено таблиц — ${r.tables}, объектов — ${r.objects}. Объём объектов — ${number(r.bytes)} байт.</p>
        <ul class="facts"><li>Потеря по времени, RPO<b>${time(r.rpo_ms)}</b></li><li>Возврат в работу, RTO<b>${time(r.rto_ms)}</b></li><li>Повторные отправки<b>${r.repeated_external_attempts}</b></li></ul>
        <p class="small">Замер на тестовой базе. Срок восстановления рабочей установки зависит от объёма данных.</p>
      </article>
      <article class="panel load"><h3>Нагрузка</h3>${source(l.revision, l.finished_at, checkout)}
        <p><strong>${number(l.success)} из ${number(l.requests)}</strong> успешных запросов за ${number(l.seconds / 60)} мин. Средняя скорость — ${number(Math.round(l.rps * 100) / 100)} запроса в секунду.</p>
        <p class="small">${h(l.platform === 'win32' ? 'Windows' : l.platform)} · ${generator}. ${l.reference_hardware ? 'Окружение отмечено как эталонное.' : 'Для приёмки нужен повтор на эталонном стенде.'}</p>
        <h4>Задержка для 95% запросов</h4><ul class="facts">${values}</ul>
        <p>С учётом прогрева сверено ${number(l.verified_total)} из ${number(l.confirmed_total)} подтверждённых изменений. Потеряно — ${l.loss}.</p>
        <p>Импорт CSV · ${number(l.csv.imported)} из ${number(l.csv.rows)} строк за ${time(l.csv.ms)}.</p>
        <strong class="tag ${l.numeric_targets_met ? 'passed' : 'blocked'}">${l.numeric_targets_met ? 'Числовые цели выполнены' : 'Есть отклонения'}</strong>
      </article>
      ${
        smoke && p
          ? `<article class="panel physical">
        <h3>Восстановление на момент времени</h3>${source(smoke.revision, smoke.finished_at, checkout)}
        <p>После возврата на выбранную точку журнала доступна версия ${p.restored_version} карточки и прежний файл. Более поздняя версия ${p.discarded_version} отсутствует.</p>
        <ul class="facts"><li>RPO<b>${time(p.rpo_ms)}</b></li><li>RTO<b>${time(p.rto_ms)}</b></li><li>Повторные отправки<b>${p.repeated_external_attempts}</b></li></ul>
        <details><summary>Состав поставки</summary>
          <p>Проверок HTTPS и процессов — ${smoke.checks.length}. Миграций — ${smoke.migrations}.</p>
          <ul class="files">${smoke.images.map((i) => `<li>${h(i.name)}<code>${h(i.id)}</code></li>`).join('')}</ul>
        </details>
      </article>`
          : ''
      }
    ${replay ? receiptPanel(replay) : ''}</div></section>`
}

function asset(file: 'acceptance.css' | 'acceptance-ui.js') {
  const text = readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  return { text, hash: createHash('sha256').update(text).digest('base64') }
}

const option = (value: string, label = value) => `<option value="${h(value)}">${h(label)}</option>`

export function acceptancePage(data: Results, checkout: Checkout, verification?: Smoke | Receipt) {
  const smoke = verification && 'receiver' in verification ? verification.receiver : verification
  const replay = verification && 'receiver' in verification ? verification : undefined
  const css = asset('acceptance.css'),
    js = asset('acceptance-ui.js')
  const { entries, summary } = data
  const descriptions = readDescriptions(data.text)
  const adapters = adapterRows(data.adapters)
  const pending = entries.filter((e) => e.state !== 'passed')
  const unique = (key: 'milestone' | 'package') =>
    [...new Set(entries.map((entry) => entry[key]))]
      .sort()
      .map((s) => option(s))
      .join('')
  const latest = entries.flatMap((e) => e.evidence.map((r) => Date.parse(r.finished_at)))
  if (smoke) latest.push(Date.parse(smoke.finished_at))
  if (replay) latest.push(...replay.journeys.runs.map((run) => Date.parse(run.finished_at)))
  const stamp = latest.length ? day(new Date(Math.max(...latest)).toISOString()) : 'Нет данных'
  const situation = replay
    ? 'Повторная проверка поставки'
    : smoke
      ? 'Проверка поставки'
      : checkout.dirty
        ? 'Рабочая копия с изменениями'
        : 'Реестр проверок'
  const pageTag = checkout.revision ? h(checkout.revision) : 'Источник без Git'
  const packageNames = unique('package')
  const statusNames = states.map((s) => option(s, stateLabel[s])).join('')
  const headline = pending.length ? 'Открытые пункты' : 'Все пункты реестра пройдены'
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${css.hash}'; script-src 'sha256-${js.hash}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Приёмка · Контур задач</title><style>${css.text}</style></head>
<body id="top"><a class="skip" href="#registry">Перейти к реестру</a>
<header><div class="wrap head"><a class="brand" href="#top"><svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true"><rect width="30" height="30" fill="#2e49c4" rx="9"/><path d="m7 15 5 5L23 9" fill="none" stroke="#fff" stroke-linecap="round" stroke-linejoin="round" stroke-width="3.6"/></svg>Контур задач</a>
<nav aria-label="Разделы отчёта"><a href="#registry">Реестр</a><a href="#metrics">Замеры</a><a href="#connections">Подключения</a></nav>
<button class="print" hidden type="button">Печать</button></div></header>
<main class="wrap">
  <div class="title"><div><div class="kicker">${situation}</div><h1>Состояние проекта</h1></div>
    <div class="build"><span>Последняя проверка · ${stamp}</span><code>${pageTag}</code></div>
  </div>
  <div class="tiles">${tile('Требования', summary.requirements)}${tile('Критерии приёмки', summary.checks)}${tile('Пакеты разработки', summary.packages)}</div>
  ${replay ? '<p><a href="#replay">Результаты повторной проверки и время сценариев Q2 ↓</a></p>' : ''}<section class="attention" aria-labelledby="pending"><h2 id="pending">${headline}${pending.length ? ' · ' + pending.length : ''}</h2>
    ${pending.map((row) => `<a href="#${h(row.requirement)}"><strong>${h(row.requirement)}</strong><span>${h(row.open_questions[0] ?? descriptions.get(row.requirement)!)}</span><span aria-hidden="true">→</span></a>`).join('')}
  </section>
  <section aria-labelledby="registry"><div class="section-head"><h2 id="registry">Реестр проверок</h2><output id="count" aria-live="polite">${entries.length} из ${entries.length}</output></div>
    <p class="small">Проверки относятся к разным версиям проекта. Раскройте строку, чтобы увидеть выдержку из ТЗ, связанные проверки и файлы.</p>
    <div class="filters" hidden>
      <label>Поиск<input type="search" id="query" placeholder="Код, текст, файл или коммит" autocomplete="off"></label>
      <label>Статус<select id="state"><option value="">Все статусы</option>${statusNames}</select></label>
      <label>Тип<select id="kind"><option value="">Все пункты</option>${option('requirement', 'Требования')}${option('check', 'Критерии приёмки')}</select></label>
      <label>Этап<select id="stage"><option value="">Все этапы</option>${unique('milestone')}</select></label>
      <label>Пакет<select id="package"><option value="">Все пакеты</option>${packageNames}</select></label>
      <button class="reset" type="button">Сбросить</button>
    </div>
    <div class="records">${entries.map((e) => record(e, descriptions)).join('')}</div>
    <div class="more" hidden><button type="button" id="next">Показать ещё</button><button type="button" id="all">Показать все</button><a href="#registry">К фильтрам ↑</a></div>
    <p id="empty" hidden>Совпадений нет. Измените фильтры или сбросьте поиск.</p>
  </section>
  ${measurements(data, checkout, smoke, replay)}
  <section aria-labelledby="connections"><div class="section-head"><h2 id="connections">Подключения и инфраструктура</h2><span class="counter">${adapters.length}</span></div>
    <p class="small">Для каждого подключения указаны границы проверок. Работа с имитацией сервиса подтверждает поведение приложения. Доступ к реальному поставщику проверяется отдельно.</p>
    <div class="adapters">${adapters.map((a) => `<details><summary>${h(a.name)}</summary><h3>Что проверено</h3><p>${h(a.verified)}</p><h3>Что проверить на установке</h3><p>${h(a.remaining)}</p></details>`).join('')}</div>
  </section>
</main>
<footer class="wrap"><span>Контур задач · Данные из ТЗ и реестра проверок</span><a href="#top">Наверх ↑</a></footer>
<script>${js.text}</script></body></html>
`
}
