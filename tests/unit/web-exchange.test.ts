import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importedFile, sources } from '../../packages/contracts/src/source-import.js'
import { sheetTarget } from '../../packages/contracts/src/sheets.js'
import {
  sourceNames,
  applyMapping,
  addUnknown,
  spreadsheetId,
  spreadsheetCell,
} from '../../apps/web/src/exchange.js'

test('W5-04 импорт различает пропуск, отсутствие выбора и одноимённые значения разных полей', () => {
  assert.deepEqual(Object.keys(sourceNames), [...sources])
  const name = 'Название'
  const list = addUnknown(
    [],
    [
      { field: 'type', value: name },
      { field: 'status', value: name },
    ],
  )
  const next = addUnknown(list, [
    { field: 'type', value: name },
    { field: 'assignee', value: 'constructor' },
  ])
  assert.equal(next.length, 3)
  assert.equal(applyMapping(next), undefined)
  const uid = '00000000-0000-4000-8000-000000000001'
  const mapping = applyMapping(
    next.map((row) => ({ ...row, selected: row.field === 'status' ? 'skip' : uid })),
  )
  assert.deepEqual(mapping, {
    types: { [name]: uid },
    statuses: { [name]: null },
    assignees: { constructor: uid },
  })
  assert.ok(
    importedFile.safeParse({ source: 'JIRA', project_id: uid, default_type_id: uid, file: '[]', mapping })
      .success,
  )
  assert.equal(list.length, 2)
})

test('W5-04 таблицы принимают только идентификатор или ссылку на документ Google Sheets, начальная ячейка соответствует контракту', () => {
  assert.equal(spreadsheetId('  test_01-F  '), 'test_01-F')
  assert.equal(spreadsheetId('https://docs.google.com/spreadsheets/d/test_01-F/edit#gid=1'), 'test_01-F')
  for (const bad of [
    'https://other.invalid/spreadsheets/d/test/edit',
    'https://docs.google.com.evil.invalid/spreadsheets/d/abc',
    'http://docs.google.com/spreadsheets/d/abc',
    'tab/a',
    'abc?bad=1',
    'https://docs.google.com/document/d/abc',
    'a'.repeat(161),
  ])
    assert.equal(spreadsheetId(bad), '')
  assert.equal(spreadsheetCell('z8'), 'Z8')
  assert.equal(spreadsheetCell('AA1'), 'AA1')
  for (const cell of ['A0', 'A1:B2', 'AAAA1', 'Я1', '!A1', '1A', 'A01', 'Z10000000'])
    assert.equal(spreadsheetCell(cell), '')
  assert.ok(
    sheetTarget.safeParse({
      connection_id: '00000000-0000-4000-8000-000000000001',
      spreadsheet_id: spreadsheetId('sheet-test'),
      sheet: 'План',
      start_cell: spreadsheetCell('E100'),
    }).success,
  )
})
