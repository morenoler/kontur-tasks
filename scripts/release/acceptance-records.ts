import type { Entry } from '../spec-index.js'

export const stateLabel = {
  passed: 'Пройдено',
  blocked: 'Ожидает проверки',
  todo: 'В очереди',
  in_progress: 'В работе',
  review: 'На проверке',
} satisfies Record<Entry['state'], string>

export function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

// Keep visible prose from the controlled Markdown documents. No markup or
// destination from a document is interpreted as an HTML tag or a URL.
function plain(text: string) {
  return text
    .trim()
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replaceAll('`', '')
    .replaceAll('**', '')
}
export function readDescriptions(source: string) {
  const descriptions = new Map<string, string>()
  for (const line of source.split(/\r?\n/)) {
    const heading = /^(?:- )?\*\*((?:AC-)?[ABWPSXQ]\d+-\d{2})\*\* \[M\d\]\s+(.+)$/.exec(line)
    const story = /^\| (AC-Q2-\d{2}) · M\d \| (.+?) \| (.+) \|$/.exec(line)
    if (heading) descriptions.set(heading[1]!, plain(heading[2]!))
    if (story) descriptions.set(story[1]!, plain(story[2]!) + '. Ожидаемый результат — ' + plain(story[3]!))
  }
  return descriptions
}

export function adapterRows(source: string) {
  const rows = source
    .split(/\r?\n/)
    .filter((l) => l.startsWith('| ') && !/^\| (?:Граница |---)/.test(l))
    .map((line) => {
      const [, name, verified, remaining, tail] = line.split('|').map(plain)
      if (!name || !verified || !remaining || tail !== '') throw new Error('Check adapter table columns.')
      return { name, verified, remaining }
    })
  if (!rows.length || new Set(rows.map((r) => r.name)).size !== rows.length)
    throw new Error('Check adapter names.')
  return rows
}

export function day(stamp: string) {
  return new Date(stamp).toISOString().slice(0, 10).split('-').reverse().join('.')
}

const h = escapeHtml

export function hashTag(revision: string | null) {
  if (!revision) return '<span class="faint">Не указана</span>'
  return `<code title="${h(revision)}">${h(revision.slice(0, 7))}</code>`
}

export function record(row: Entry, descriptions: Map<string, string>) {
  const {
    requirement: id,
    milestone,
    package: pkg,
    state,
    tests,
    implementation_files: files,
    evidence,
    revision,
  } = row
  const description = descriptions.get(id)
  if (!description) throw new Error('Missing requirement text for ' + id)
  const last = evidence.reduce<(typeof evidence)[number] | undefined>(
    (newer, item) => (!newer || Date.parse(item.finished_at) > Date.parse(newer.finished_at) ? item : newer),
    undefined,
  )
  const blocked = row.open_questions.map((note) => `<p class="reason">${h(note)}</p>`).join('')
  const checks = row.acceptance
    .filter((key) => descriptions.has(key))
    .map((key) => `<a href="#${h(key)}">${h(key)}</a>`)
    .join(' · ')
  return `<details class="record" id="${h(id)}" data-stage="${h(milestone)}" data-kind="${row.kind}" data-package="${h(pkg)}" data-state="${state}">
    <summary>
      <span class="identity"><strong>${h(id)}</strong><small>${h(milestone)} · ${h(pkg)}</small></span>
      <span class="excerpt">${h(description)}</span>
      <span class="tag ${state}">${stateLabel[state]}</span>
      <span class="revision">${hashTag(revision)}</span><span class="carat" aria-hidden="true"></span>
    </summary>
    <div class="expanded">
      ${blocked}
      <dl class="properties">
        <div><dt>Версия в реестре</dt><dd>${revision ? '<code>' + h(revision) + '</code>' : 'Не указана'}</dd></div>
        <div><dt>Последняя запись</dt><dd>${last ? day(last.finished_at) + ' · код выхода ' + last.exit_code : 'Нет записей'}</dd></div>
        ${checks ? '<div><dt>Критерии приёмки</dt><dd>' + checks + '</dd></div>' : ''}
      </dl>
      ${tests.length ? `<details><summary>Проверки · ${tests.length}</summary><ul class="tests">${tests.map((t) => `<li>${h(t.name)}<code>${h(t.file)}</code></li>`).join('')}</ul></details>` : ''}
      ${files.length ? `<details><summary>Файлы реализации · ${files.length}</summary><ul class="files">${files.map((f) => `<li><code>${h(f)}</code></li>`).join('')}</ul></details>` : ''}
    </div>
  </details>`
}
