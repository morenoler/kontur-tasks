import { CsvError, maxCsvRows, readCsv } from './csv.js'
import type { AssetScalar } from './assets.js'

export const assetUnits = ['B', 'KB', 'MB', 'GB', 'TB', 'KiB', 'MiB', 'GiB', 'TiB'] as const
export const assetActions = ['CREATE', 'UPDATE', 'LINK', 'UNCHANGED', 'CONFLICT'] as const
export const assetMatches = ['EXTERNAL_ID', 'SERIAL_NUMBER', 'SELECTION', 'NONE'] as const
export const assetColumns = ['asset_key', 'type', 'status', 'owner_id'] as const
export const assetFormats = ['CSV', 'JSON', 'XML', 'XLSX', 'DOCX'] as const
export const maxSnapshotLength = 524288
export type SnapshotRecord = Record<string, AssetScalar | null>
export type InventoryFile = { format: 'CSV' | 'JSON'; content: string; delimiter?: ',' | ';' | '\t' }
export type InventoryTable = { headers: string[]; records: SnapshotRecord[] }

function jsonField(value: unknown) {
  if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))
    return value
  if (typeof value === 'string' && !/[\0\ud800-\udfff]/u.test(value)) return value
  throw new CsvError('EXPECTED_SCALAR')
}

// The file-picker and the API share the exact same parser. JSON fields may
// vary across devices, so a missing field remains distinct from explicit null.
export function inventoryTable(input: InventoryFile): InventoryTable {
  if (input.content.length > maxSnapshotLength) throw new CsvError('FILE_TOO_LARGE')
  if (input.format === 'CSV') {
    const { headers, rows } = readCsv(input.content, input.delimiter ?? ',')
    return { headers, records: rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]!]))) }
  }
  let values: unknown
  try {
    values = JSON.parse(input.content.replace(/^\ufeff/, ''))
  } catch {
    throw new CsvError('INVALID_JSON')
  }
  if (!Array.isArray(values) || !values.length || values.length > maxCsvRows) throw new CsvError('BATCH_SIZE')
  const headers = new Set<string>()
  const records = values.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new CsvError('EXPECTED_RECORD')
    const seen = new Set<string>()
    const parsed = Object.entries(entry).map(([field, value]) => {
      const key = field.trim()
      if (!key || key.length > 180 || seen.has(key) || /[\0\ud800-\udfff]/u.test(key))
        throw new CsvError('INVALID_HEADER')
      seen.add(key)
      headers.add(key)
      if (headers.size > 128) throw new CsvError('TOO_MANY_COLUMNS')
      return [key, jsonField(value)] as const
    })
    if (!parsed.length) throw new CsvError('EXPECTED_RECORD')
    return Object.fromEntries(parsed)
  })
  return { headers: [...headers], records }
}
