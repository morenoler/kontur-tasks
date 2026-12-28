import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync, strFromU8 } from 'fflate'
import { serializeDocument, columnLabel } from '../../packages/domain/src/documents.js'
const table = {
  columns: ['key', 'summary', 'points', 'due', 'created'],
  rows: [
    ['SHOP-1', '=2 + 3 <x> & "дорога"\nэтап 2', 3.5, '2027-01-21', '2027-01-21T15:40:00+03:00'],
    ['APP-3', 'Задача', null, null, null],
  ],
  timezone: 'Europe/Moscow',
}
test('W5-04 X2-04: document formats preserve types, XML escaping and literal spreadsheet formulas', () => {
  const text = (format: 'XML' | 'JSON') => serializeDocument(table, format).toString('utf8')
  const rows = JSON.parse(text('JSON'))
  assert.deepEqual(rows[1], { key: 'APP-3', summary: 'Задача', points: null, due: null, created: null })
  assert.equal(rows[0].points, 3.5)
  assert.match(text('XML'), /&lt;x&gt; &amp; &quot;дорога&quot;/)
  for (const [format, part] of [
    ['XLSX', 'xl/worksheets/sheet1.xml'],
    ['DOCX', 'word/document.xml'],
  ] as const) {
    const files = unzipSync(serializeDocument(table, format))
    assert.ok(files['[Content_Types].xml'])
    assert.ok(files['_rels/.rels'])
    const content = strFromU8(files[part]!)
    assert.ok(content.includes('=2 + 3 &lt;x&gt; &amp;'))
    assert.doesNotMatch(content, /<f[ >]|<w:instrText/)
    if (format === 'XLSX') {
      assert.ok(content.includes('<v>3.5</v>'))
      assert.ok(content.includes('r="D2" s="2"'))
      assert.ok(content.includes('r="E2" s="3"'))
      assert.ok(content.includes('t="inlineStr"'))
    } else assert.match(content, /<w:br\/>/)
  }
  assert.deepEqual([1, 26, 27, 52, 702, 703].map(columnLabel), ['A', 'Z', 'AA', 'AZ', 'ZZ', 'AAA'])
})
