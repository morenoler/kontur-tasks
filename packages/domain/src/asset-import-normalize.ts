import { CsvError } from '../../contracts/src/csv.js'
import type { AssetType, AssetAttribute, AssetPatch, AssetScalar } from '../../contracts/src/assets.js'
import type { AssetImport, AssetMapping, AssetPreview } from '../../contracts/src/asset-imports.js'
import {
  inventoryTable,
  assetUnits,
  type SnapshotRecord,
} from '../../contracts/src/asset-transfer-options.js'
import { normalizeSerial } from './asset-values.js'
import { invalid } from './errors.js'

export type Incoming = {
  external_id: string
  serial: string | null
  patch: AssetPatch
  normalized: AssetPreview['normalized']
  error: string | null
}
type Rule = AssetMapping['attributes'][string]
type Unit = (typeof assetUnits)[number]
const bytes: Record<Unit, number> = {
  B: 1,
  KB: 1e3,
  MB: 1e6,
  GB: 1e9,
  TB: 1e12,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  TiB: 1024 ** 4,
}
function unit(raw: string) {
  return assetUnits.find((key) => key.toLowerCase() === raw.toLowerCase())
}
function numberValue(key: string, input: string, rule: Rule) {
  const found = /^([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:[Ee][+-]?\d+)?)\s*([a-zA-Z]+)?$/.exec(input)
  if (!found) throw new CsvError('EXPECTED_NUMBER')
  const raw = Number(found[1]!.replace(',', '.'))
  const from = found[2] ? unit(found[2]) : rule.unit?.from
  const to = rule.unit?.to ?? unit(key.split('_').at(-1)!)
  if ((found[2] && !from) || (from && !to) || (rule.unit && from !== rule.unit.from))
    throw new CsvError('INVALID_UNIT')
  const value = from && to ? raw * (bytes[from] / bytes[to]) : raw
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)
    throw new CsvError('EXPECTED_NUMBER')
  return value
}
function scalar(field: AssetAttribute, raw: AssetScalar | null, rule: Rule) {
  const value = String(raw ?? '')
    .normalize('NFKC')
    .trim()
  if (!value) return null
  switch (field.kind) {
    case 'NUMBER':
      return numberValue(field.key, value, rule)
    case 'BOOLEAN':
      if (['true', 'yes', 'да', '1'].includes(value.toLowerCase())) return true
      if (['false', 'no', 'нет', '0'].includes(value.toLowerCase())) return false
      throw new CsvError('EXPECTED_BOOLEAN')
    case 'OBJECT':
    case 'USER':
      return value.toLowerCase()
    default:
      return field.key === 'serial_number' ? normalizeSerial(value) : value
  }
}

function normalize(row: SnapshotRecord, mapping: AssetMapping, type: AssetType): Incoming {
  const result: Incoming = { external_id: '', patch: {}, normalized: [], serial: null, error: null }
  const change = (field: string, before: unknown, after: unknown) => {
    const input = String(before ?? ''),
      output = String(after ?? '')
    if (input !== output) result.normalized.push({ field, input, output })
  }
  const value = (key: string, name: string | undefined, transform = (v: string) => v) => {
    if (!name || !Object.hasOwn(row, name)) return
    const raw = row[name],
      text = transform(
        String(raw ?? '')
          .normalize('NFKC')
          .trim(),
      )
    change(key, raw, text)
    return text
  }
  result.external_id = value('external_id', mapping.external_id) ?? ''
  if (!result.external_id || result.external_id.length > 256) result.error = 'INVALID_EXTERNAL_ID'
  const assetKey = value('asset_key', mapping.asset_key)
  const status = value('status', mapping.status, (v) => v.toUpperCase())
  const owner = value('owner_id', mapping.owner_id, (v) => v.toLowerCase())
  if (assetKey) result.patch.asset_key = assetKey
  if (status) result.patch.status = status
  if (owner !== undefined) result.patch.owner_id = owner || null
  const attrs: Record<string, AssetScalar | null> = {}
  for (const field of type.attributes) {
    const rule = mapping.attributes[field.key]
    if (!rule || !Object.hasOwn(row, rule.column)) continue
    try {
      const before = row[rule.column]!
      const after = scalar(field, before, rule)
      attrs[field.key] = after
      if (field.key === 'serial_number' && typeof after === 'string') result.serial = after
      const oldUnit = rule.unit && !/[a-zA-Z]$/.test(String(before ?? '').trim()) ? ' ' + rule.unit.from : ''
      if (rule.unit && after !== null)
        change(field.key, String(before) + oldUnit, String(after) + ' ' + rule.unit.to)
      else change(field.key, before, after)
    } catch (error) {
      if (!(error instanceof CsvError)) throw error
      result.error ??= error.code
    }
  }
  result.patch.attributes = attrs
  return result
}

// Mark every occurrence, including the first one. Snapshot order must never
// decide which external key silently claims a duplicated serial number.
export function duplicates<T>(
  items: T[],
  identifier: (item: T) => string | null | undefined,
  onConflict: (item: T) => void,
) {
  const seen = new Map<string, T>()
  for (const item of items) {
    const key = identifier(item)
    if (!key) continue
    const previous = seen.get(key)
    if (previous) {
      onConflict(previous)
      onConflict(item)
    } else seen.set(key, item)
  }
}
export function normalizeImport(input: AssetImport, type: AssetType) {
  const map = input.mapping
  const table = (() => {
    try {
      return inventoryTable(input)
    } catch (error) {
      if (error instanceof CsvError) invalid('content', error.code)
      throw error
    }
  })()
  const columns = [
    map.external_id,
    map.asset_key,
    map.status,
    map.owner_id,
    ...Object.values(map.attributes).map((v) => v.column),
  ].filter((key): key is string => key !== undefined)
  const used = new Set(columns)
  if (columns.length !== used.size || columns.some((key) => !table.headers.includes(key)))
    invalid('mapping', 'INVALID_MAPPING')
  for (const [key, rule] of Object.entries(map.attributes)) {
    const field = type.attributes.find((a) => a.key === key)
    if (!field) invalid('mapping.attributes', 'UNKNOWN_ATTRIBUTE')
    if (rule.unit && field.kind !== 'NUMBER') invalid('mapping.attributes', 'INVALID_UNIT')
  }
  const incoming = table.records.map((row) => normalize(row, map, type))
  duplicates(
    incoming,
    (row) => row.external_id,
    (row) => {
      row.error ??= 'DUPLICATE_EXTERNAL_ID'
    },
  )
  duplicates(
    incoming,
    (row) => row.serial,
    (row) => {
      row.error ??= 'SERIAL_CONFLICT'
    },
  )
  return { incoming, unmapped: table.headers.filter((key) => !used.has(key)) }
}
