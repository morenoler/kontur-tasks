import { strToU8, zipSync } from 'fflate'
import { Problem } from './errors.js'

export type ExportCell = string | number | null
export type Grid = { entity?: 'asset'; columns: string[]; rows: ExportCell[][]; timezone: string }
export type Format = 'XLSX' | 'DOCX' | 'JSON' | 'XML'
export const mime = {
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  JSON: 'application/json',
  XML: 'application/xml',
} as const
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const xml = (text: unknown) =>
  String(text ?? '')
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '�')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const office = 'application/vnd.openxmlformats-officedocument.'
function relations(targets: string[][]) {
  return (
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    targets
      .map(
        ([type, target], i) =>
          '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + '/' + type + '" Target="' + target + '"/>',
      )
      .join('') +
    '</Relationships>'
  )
}
function bundle(main: string, parts: Record<string, [string, string]>, links?: string) {
  const files: Record<string, Uint8Array> = {}
  function put(path: string, data: string) {
    files[path] = strToU8(header + data)
  }
  put('_rels/.rels', relations([['officeDocument', main]]))
  if (links) put('xl/_rels/workbook.xml.rels', links)
  const types = Object.entries(parts).map(([name, [type, body]]) => {
    put(name, body)
    return '<Override PartName="/' + name + '" ContentType="' + office + type + '+xml"/>'
  })
  put(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      types.join('') +
      '</Types>',
  )
  return Buffer.from(zipSync(files, { level: 4 }))
}
export function columnLabel(index: number) {
  let out = ''
  for (let n = index; n > 0; n = Math.floor((n - 1) / 26))
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out
  return out
}
const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const styles =
  '<styleSheet xmlns="' +
  spreadsheet +
  '">' +
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF174786"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'

function excelCell(ref: string, field: string, v: ExportCell, first: boolean) {
  if (v === null) return '<c r="' + ref + '"/>'
  if (typeof v === 'number') return '<c r="' + ref + '"><v>' + v + '</v></c>'
  if (!first && (field === 'due' || field === 'created' || field === 'updated')) {
    // Grid timestamps already represent the viewer's local wall clock.
    const ms = Date.parse(v.slice(0, field === 'due' ? 10 : 19) + (field === 'due' ? 'T00:00:00Z' : 'Z'))
    if (Number.isFinite(ms) && ms >= Date.UTC(1900, 2, 1))
      return (
        '<c r="' + ref + '" s="' + (field === 'due' ? 2 : 3) + '"><v>' + (ms / 86400000 + 25569) + '</v></c>'
      )
  }
  if (v.length > 32767) throw new Problem('PAYLOAD_TOO_LARGE')
  const literal = xml(v.replace(/_x[\da-f]{4}_/gi, (m) => '_x005F_' + m.slice(1)))
  return (
    '<c r="' +
    ref +
    '" s="' +
    (first ? 1 : 0) +
    '" t="inlineStr"><is><t xml:space="preserve">' +
    literal +
    '</t></is></c>'
  )
}

function workbook(grid: Grid) {
  const { columns, rows } = grid
  if (rows.length >= 1048576) throw new Problem('PAYLOAD_TOO_LARGE')
  const names = columns.map((_, i) => columnLabel(i + 1))
  const width = columns
    .map(
      (v, i) =>
        '<col min="' +
        (i + 1) +
        '" max="' +
        (i + 1) +
        '" width="' +
        (v === 'summary' ? 60 : v === 'key' ? 16 : 24) +
        '" customWidth="1"/>',
    )
    .join('')
  const sheet = [columns, ...rows]
    .map(
      (row, r) =>
        '<row r="' +
        (r + 1) +
        '">' +
        row.map((v, c) => excelCell(names[c]! + (r + 1), columns[c]!, v, !r)).join('') +
        '</row>',
    )
    .join('')
  return bundle(
    'xl/workbook.xml',
    {
      'xl/workbook.xml': [
        'spreadsheetml.sheet.main',
        '<workbook xmlns="' +
          spreadsheet +
          '" xmlns:r="' +
          rel +
          '"><sheets><sheet name="' +
          (grid.entity === 'asset' ? 'Assets' : 'Issues') +
          '" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ],
      'xl/styles.xml': ['spreadsheetml.styles', styles],
      'xl/worksheets/sheet1.xml': [
        'spreadsheetml.worksheet',
        '<worksheet xmlns="' +
          spreadsheet +
          '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' +
          width +
          '</cols><sheetData>' +
          sheet +
          '</sheetData><autoFilter ref="A1:' +
          names.at(-1) +
          (rows.length + 1) +
          '"/></worksheet>',
      ],
    },
    relations([
      ['worksheet', 'worksheets/sheet1.xml'],
      ['styles', 'styles.xml'],
    ]),
  )
}
function document(grid: Grid) {
  const runs = (v: string) =>
    v
      .split(/\r?\n/)
      .map((s) => '<w:t xml:space="preserve">' + xml(s) + '</w:t>')
      .join('<w:br/>')
  const heading =
    '<w:p><w:r><w:rPr><w:b/><w:color w:val="174786"/><w:sz w:val="34"/></w:rPr><w:t>Контур задач · ' +
    grid.rows.length +
    '</w:t></w:r></w:p><w:p><w:r><w:t>' +
    xml(grid.timezone) +
    '</w:t></w:r></w:p>'
  // Split wide selections into readable groups while retaining all columns.
  let tables = ''
  for (let offset = 0; offset < grid.columns.length; offset += 7) {
    const fields = grid.columns.slice(offset, offset + 7)
    const widths = fields.map((f) => (f === 'summary' ? 3 : 1))
    const sizes = widths.map((w) => Math.floor((15200 * w) / widths.reduce((a, b) => a + b, 0)))
    const rows = [grid.columns, ...grid.rows]
      .map((row, i) => {
        const cells = row
          .slice(offset, offset + 7)
          .map(
            (v, c) =>
              '<w:tc><w:tcPr><w:tcW w:w="' +
              sizes[c] +
              '" w:type="dxa"/><w:shd w:fill="' +
              (!i ? '174786' : i % 2 ? 'EAF1F8' : 'FFFFFF') +
              '"/></w:tcPr><w:p><w:r><w:rPr>' +
              (!i ? '<w:b/><w:color w:val="FFFFFF"/>' : '') +
              '<w:sz w:val="19"/></w:rPr>' +
              runs(String(v ?? '')) +
              '</w:r></w:p></w:tc>',
          )
          .join('')
        return '<w:tr>' + (!i ? '<w:trPr><w:tblHeader/></w:trPr>' : '') + cells + '</w:tr>'
      })
      .join('')
    tables +=
      '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid>' +
      sizes.map((s) => '<w:gridCol w:w="' + s + '"/>').join('') +
      '</w:tblGrid>' +
      rows +
      '</w:tbl><w:p/>'
  }
  return bundle('word/document.xml', {
    'word/document.xml': [
      'wordprocessingml.document.main',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        heading +
        tables +
        '<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr></w:body></w:document>',
    ],
  })
}
export function serializeDocument(grid: Grid, format: Format): Buffer {
  const { columns, rows } = grid
  const tag = grid.entity === 'asset' ? 'asset' : 'issue'
  if (format === 'XLSX') return workbook(grid)
  if (format === 'DOCX') return document(grid)
  if (format === 'JSON')
    return Buffer.from(
      JSON.stringify(rows.map((r) => Object.fromEntries(columns.map((field, i) => [field, r[i]])))),
    )
  return Buffer.from(
    header +
      '<' +
      tag +
      's timezone="' +
      xml(grid.timezone) +
      '">' +
      rows
        .map(
          (r) =>
            '<' +
            tag +
            '>' +
            r
              .map(
                (v, i) =>
                  '<field name="' +
                  xml(columns[i]) +
                  '" type="' +
                  (v === null ? 'null' : typeof v) +
                  '">' +
                  xml(v) +
                  '</field>',
              )
              .join('') +
            '</' +
            tag +
            '>',
        )
        .join('') +
      '</' +
      tag +
      's>',
  )
}
