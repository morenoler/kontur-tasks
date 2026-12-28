import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { adapterRows, day, readDescriptions } from '../../scripts/release/acceptance-records.js'
import { acceptancePage } from '../../scripts/release/acceptance-view.js'
import { collectEvidence } from '../../scripts/release/report.js'
import { selectStories } from '../../scripts/journeys.js'

const snapshot = collectEvidence()
const preview = { revision: null, dirty: null }

test('Q3-06: offline page covers the complete register and distinguishes measured revisions', async () => {
  const data = await snapshot
  const page = acceptancePage(data, preview)
  assert.ok(page.includes('Источник без Git'))
  assert.ok(!page.includes('эта версия'))
  assert.ok(!page.includes('Проверка поставки'))
  assert.equal(page.match(/class="record"/g)?.length, data.entries.length)
  assert.equal(page.match(/class="reason"/g)?.length, data.entries.flatMap((e) => e.open_questions).length)
  const descriptions = readDescriptions(data.text)
  for (const item of data.entries) {
    assert.ok(descriptions.get(item.requirement))
    assert.ok(page.includes(`id="${item.requirement}"`))
  }
  for (const id of selectStories()) assert.ok(page.includes(`href="#${id}"`))
  const revision = data.journeys.revision
  assert.ok(acceptancePage(data, { revision, dirty: false }).includes('эта версия'))
  const changed = acceptancePage(data, { revision, dirty: true })
  assert.ok(changed.includes('Рабочая копия с изменениями'))
  assert.ok(!changed.includes('эта версия'))
  const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n')
  assert.equal(
    acceptancePage({ ...data, text: crlf(data.text), adapters: crlf(data.adapters) }, preview) === page,
    true,
  )
  assert.throws(() => acceptancePage({ ...data, text: '' }, preview), /Missing requirement text/)
  assert.equal(day('2026-10-21T01:10:00+03:00'), '20.10.2026')
})

test('Q3-06: browser report treats prose as text and excludes command lines and private notes', async () => {
  const data = structuredClone(await snapshot)
  const first = data.entries[0]!
  const payload = '</script><img src="a" onerror="alert(1)"> & \'<tag>\''
  first.tests.push({ file: 'x', name: payload })
  first.open_questions.push(payload)
  first.implementation_files.push(payload)
  first.evidence.push({
    command: 'secret-command-line',
    note: 'private-data',
    exit_code: 1,
    finished_at: '2027-01-01T00:00:00Z',
  })
  data.adapters += '\n| Host | ' + payload + ' | [Service](https://secret-link.invalid/) |\n'
  const page = acceptancePage(data, preview)
  assert.ok(!/secret-command-line|private-data|secret-link|<img|<tag>/.test(page))
  assert.equal(page.match(/&lt;\/script&gt;&lt;img src=&quot;a&quot;/g)?.length, 4)
  assert.ok(page.includes('код выхода 1'))
  assert.deepEqual(
    [...page.matchAll(/<a href="([^"]+)"/g)].filter((m) => !m[1]?.startsWith('#')),
    [],
  )
  assert.ok(page.includes("default-src 'none'"))
  for (const tag of ['script', 'style']) {
    const bodies = [...page.matchAll(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>', 'g'))]
    assert.equal(bodies.length, 1)
    const hash = createHash('sha256').update(bodies[0]![1]!).digest('base64')
    assert.ok(page.includes(`${tag}-src 'sha256-${hash}'`))
  }
})

test('Q3-06: incomplete or ambiguous adapter rows fail report generation', () => {
  assert.throws(() => adapterRows('No rows'), /adapter names/)
  assert.throws(() => adapterRows('| Name | test | |'), /columns/)
  assert.throws(() => adapterRows('| Name | test | next | unexpected |'), /columns/)
  assert.throws(() => adapterRows('| Name | test | next |\n| **Name** | test | next |'), /adapter names/)
})
