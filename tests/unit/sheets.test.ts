import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sheetRange } from '../../packages/domain/src/sheets.js'
import { updateValues } from '../../packages/adapters/src/sheets.js'

test('W5-04 X2-04: Sheets quotes sheet names, includes column headings, bounds the authorized range and uses a single RAW update', async () => {
  const range = sheetRange("Мир 'Север'", 'Z7', 3, 2)
  assert.equal(range, "'Мир ''Север'''!Z7:AB8")
  assert.equal(sheetRange('Отчёт', 'A1', 1, 1), "'Отчёт'!A1:A1")
  for (const name of ['My!Range', 'file:1', '  ', 'Вопросы?'])
    assert.throws(() => sheetRange(name, 'A1', 1, 1))
  assert.throws(() => sheetRange('Тест', 'ZZZ1', 2, 2))
  assert.throws(() => sheetRange('Тест', 'A9999999', 1, 3))
  const send = updateValues(async (url, init) => {
    assert.equal(new URL(String(url)).host, 'sheets.googleapis.com')
    assert.equal(new URL(String(url)).searchParams.get('valueInputOption'), 'RAW')
    assert.ok(decodeURIComponent(String(url)).includes('/values/' + range))
    assert.equal(init?.method, 'PUT')
    assert.equal(init?.redirect, 'error')
    const body = JSON.parse(String(init?.body))
    assert.deepEqual(body.values, [
      ['id', 'title', 'points'],
      [1, '=1+1', ''],
    ])
    return new Response('{}', { status: 200 })
  })
  assert.equal(
    await send(
      {
        token: 'test',
        spreadsheet: 'sheet-abcd',
        range,
        values: [
          ['id', 'title', 'points'],
          [1, '=1+1', null],
        ],
      },
      new AbortController().signal,
    ),
    200,
  )
})
