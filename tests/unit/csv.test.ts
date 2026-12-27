import assert from 'node:assert/strict'
import { test } from 'node:test'
import { csvCell } from '../../packages/domain/src/exports.js'
import { invoke } from '../../packages/contracts/src/typed-client.js'
import { ApiError } from '../../packages/contracts/src/client.js'
import { randomUUID } from 'node:crypto'

test('W5-03: CSV quotes delimiters, neutralizes leading whitespace, controls and formula markers', () => {
  for (const cell of [
    '=1',
    '  +1',
    '-45',
    '@a',
    '\tvalue',
    '\rnumber',
    '\n=42',
    '\u200b=32',
    '＝4',
    '－3',
    '＠a',
    '＋4',
  ])
    assert.equal(csvCell(cell), `"'${cell}"`)
  for (const cell of ['', 'value', 'a,b', 'a;b', 'one\nsecond', '  текст'])
    assert.equal(csvCell(cell), '"' + cell + '"')
  assert.equal(csvCell('Текст "кавычки"'), '"Текст ""кавычки"""')
})
test('A3-07 W5-03: typed client distinguishes CSV output from a JSON problem on the same URL', async (t) => {
  const data = '"key","summary"\r\n"FOO-1","Запись"\r\n'
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(data, { headers: { 'content-type': 'text/csv; charset=utf-8' } }),
  )
  const params = { tenant_id: randomUUID(), id: randomUUID() }
  const result: string = await invoke('job.result', { params })
  assert.equal(result, data)
  fetch.mock.mockImplementation(async () =>
    Response.json({ code: 'LINK_EXPIRED', message: 'Expired' }, { status: 410 }),
  )
  await assert.rejects(
    invoke('job.result', { params }),
    (e) => e instanceof ApiError && e.code === 'LINK_EXPIRED',
  )
})
