export const maxCsvRows = 10_000
export const csvColumns = [
  'key',
  'external_id',
  'parent_external_id',
  'summary',
  'description',
  'type',
  'status',
  'priority',
  'assignee',
  'labels',
  'start_date',
  'due_date',
  'points',
  'flagged',
  'original_seconds',
  'remaining_seconds',
] as const
export type CsvColumn = (typeof csvColumns)[number]
export type CsvMapping = Partial<Record<CsvColumn, string>>
export type CsvRecord = { index: number; values: CsvMapping; parent: number | null }

export function csvCell(text: string) {
  // A leading apostrophe forces a spreadsheet to import the entire cell
  // as text, including formulas preceded by whitespace or a control.
  const safe = /^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(text) ? "'" + text : text
  return '"' + safe.replaceAll('"', '""') + '"'
}

export class CsvError extends Error {
  constructor(
    public code: string,
    public row = 0,
  ) {
    super(code)
  }
}

// RFC-style double quotes, doubled quotes in values, CRLF and quoted newlines.
// Bound the table while parsing so maliciously wide files never build large arrays.
export function readCsv(text: string, delimiter: string) {
  if (![',', ';', '\t'].includes(delimiter)) throw new CsvError('DELIMITER')
  if (text.includes('\0') || /[\uD800-\uDFFF]/u.test(text)) throw new CsvError('ENCODING')
  const input = text.replace(/^\uFEFF/, '')
  const table: string[][] = []
  let record: string[] = []
  let field = '',
    quoted = false,
    closed = false
  const finishField = () => {
    if (record.length >= 128) throw new CsvError('TOO_MANY_COLUMNS', table.length)
    record.push(field)
    field = ''
    closed = false
  }
  const finishRow = () => {
    if (!field.length && !record.length && !closed) return
    if (table.length > maxCsvRows) throw new CsvError('BATCH_SIZE')
    finishField()
    if (table[0] && record.length !== table[0].length) throw new CsvError('COLUMN_COUNT', table.length)
    table.push(record)
    record = []
  }
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (quoted) {
      if (ch !== '"') field += ch
      else if (input[i + 1] === '"') {
        field += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
    } else if (ch === delimiter) finishField()
    else if (ch === '\n' || ch === '\r') {
      finishRow()
      if (ch === '\r' && input[i + 1] === '\n') i++
    } else if (closed) throw new CsvError('QUOTING', table.length)
    else if (ch === '"') {
      if (field.length) throw new CsvError('QUOTING', table.length)
      quoted = true
    } else field += ch
  }
  if (quoted) throw new CsvError('QUOTING', table.length)
  finishRow()
  const headers = table.shift()?.map((v) => v.trim())
  if (!headers || !table.length) throw new CsvError('EMPTY_FILE')
  if (
    headers.some((v) => !v || v.length > 180) ||
    new Set(headers.map((h) => h.toLowerCase())).size !== headers.length
  )
    throw new CsvError('INVALID_HEADER')
  return { headers, rows: table }
}

// Use logical data record numbers (the first record after the header is 1).
// Preserve those numbers in reports even when execution order is different.
export function arrangeCsv(text: string, delimiter: string, mapping: CsvMapping) {
  const { headers, rows } = readCsv(text, delimiter)
  const fields = csvColumns.flatMap((k) =>
    mapping[k] ? [{ key: k, index: headers.indexOf(mapping[k]!) }] : [],
  )
  if (
    !fields.length ||
    fields.some((f) => f.index < 0) ||
    new Set(fields.map((f) => f.index)).size !== fields.length
  )
    throw new CsvError('INVALID_MAPPING')
  return arrangeRecords(
    rows.map((row) => {
      const values: CsvMapping = {}
      for (const f of fields) values[f.key] = f.key === 'description' ? row[f.index]! : row[f.index]!.trim()
      return values
    }),
  )
}

export function arrangeRecords(valuesList: CsvMapping[]) {
  const ids = new Map<string, number>()
  const keys = new Set<string>()
  const records = valuesList.map((values, n): CsvRecord => {
    const external = values.external_id
    if (external) {
      if (ids.has(external)) throw new CsvError('DUPLICATE_ID', n + 1)
      ids.set(external, n + 1)
    }
    const key = values.key?.toUpperCase()
    if (key) {
      if (keys.has(key)) throw new CsvError('DUPLICATE_KEY', n + 1)
      keys.add(key)
      values.key = key
    }
    return { index: n + 1, values, parent: null }
  })
  const ordered: CsvRecord[] = []
  const children = new Map<number, CsvRecord[]>()
  for (const item of records) {
    const id = item.values.parent_external_id
    if (!id) ordered.push(item)
    else {
      const index = ids.get(id)
      if (!index) throw new CsvError('PARENT_MISSING', item.index)
      item.parent = index
      const group = children.get(index) ?? []
      group.push(item)
      children.set(index, group)
    }
  }
  for (let i = 0; i < ordered.length; i++)
    for (const child of children.get(ordered[i]!.index) ?? []) ordered.push(child)
  if (ordered.length !== records.length) throw new CsvError('PARENT_CYCLE')
  return ordered
}
