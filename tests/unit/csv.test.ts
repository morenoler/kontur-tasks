import assert from 'node:assert/strict'
import { test } from 'node:test'
import { arrangeCsv, readCsv } from '../../packages/contracts/src/csv.js'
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

test('W5-03: UTF-8 BOM, quoting, CRLF, literal newlines, trailing cells and escaped quotes', () => {
  const source = '\uFEFF Имя ;Что;Метки\r\n"Анна; А.";"Первая\r\n""Вторая""";\r\n\r\nБ;О;К\n'
  assert.deepEqual(readCsv(source, ';'), {
    headers: ['Имя', 'Что', 'Метки'],
    rows: [
      ['Анна; А.', 'Первая\r\n"Вторая"', ''],
      ['Б', 'О', 'К'],
    ],
  })
  assert.deepEqual(readCsv('A\tB\r1\t2', '\t').rows, [['1', '2']])
  assert.equal(readCsv('Name\n' + 'a\n'.repeat(10_000), ',').rows.length, 10_000)
  for (const [text, code] of [
    ['A\n' + 'a\n'.repeat(10_001), 'BATCH_SIZE'],
    ['A\n"\n', 'QUOTING'],
    ['A\na"b', 'QUOTING'],
    ['A\n"a"b', 'QUOTING'],
    ['A,B\n1', 'COLUMN_COUNT'],
    ['A\n', 'EMPTY_FILE'],
    ['A,B,\n1,2,3', 'INVALID_HEADER'],
    ['A,a\n1,2', 'INVALID_HEADER'],
    ['A\n\0', 'ENCODING'],
    ['A\n\udfff', 'ENCODING'],
    ['x,'.repeat(128) + 'y', 'TOO_MANY_COLUMNS'],
  ] as const)
    assert.throws(() => readCsv(text, ','), { message: code })
  assert.throws(() => readCsv('A\nok', '/'), /DELIMITER/)
})
test('W5-03 AC-W5-03: logical record numbers are independent from dependency order, ambiguous maps and cycles cannot enter the queue', () => {
  const mapping = { external_id: 'id', parent_external_id: 'parent', key: 'k' }
  const parse = (s: string) => arrangeCsv('id,parent,k\n' + s, ',', mapping)
  assert.deepEqual(
    parse('a,b,\nb,c,\nc,,app-2\nd,,').map((r) => [r.index, r.parent, r.values.key]),
    [
      [3, null, 'APP-2'],
      [4, null, ''],
      [2, 3, ''],
      [1, 2, ''],
    ],
  )
  for (const [input, code] of [
    ['x,x,', 'PARENT_CYCLE'],
    ['x,y,\ny,x,\nz,,', 'PARENT_CYCLE'],
    ['x,y,', 'PARENT_MISSING'],
    ['x,,\nx,,', 'DUPLICATE_ID'],
    ['x,,a-1\ny,,A-1', 'DUPLICATE_KEY'],
  ] as const)
    assert.throws(() => parse(input), { message: code })
  for (const keys of [{ summary: 'b' }, { summary: 'a', description: 'a' }, {}])
    assert.throws(() => arrangeCsv('a\n1', ',', keys), /INVALID_MAPPING/)
})
