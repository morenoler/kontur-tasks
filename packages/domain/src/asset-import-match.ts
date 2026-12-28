import { isDeepStrictEqual } from 'node:util'
import type { Tx } from '../../db/src/index.js'
import type {
  AssetType,
  AssetInput,
  AssetSummary,
  AssetSchema,
  AssetPatch,
} from '../../contracts/src/assets.js'
import type { AssetPreview, AssetBulk } from '../../contracts/src/asset-imports.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { assetsById, previewAsset } from './assets.js'
import { distinctValues } from './asset-values.js'
import { duplicates, type Incoming } from './asset-import-normalize.js'

export type Candidate = {
  preview: AssetPreview
  version: number | null
  error: string | null
  bind: boolean
  command: AssetInput | AssetPatch
  type: AssetType
}
function snapshot(row: AssetSummary): AssetInput {
  const { type_id, asset_key, status, owner_id, attributes } = row
  return { type_id, asset_key, status, owner_id, attributes }
}
function addition(type: AssetType, row: Incoming): AssetInput {
  const attributes: AssetInput['attributes'] = {}
  for (const [key, value] of Object.entries(row.patch.attributes ?? {}))
    if (value !== null) attributes[key] = value
  return {
    type_id: type.id,
    asset_key: row.patch.asset_key ?? row.external_id,
    status: row.patch.status ?? (type.statuses.includes('AVAILABLE') ? 'AVAILABLE' : type.statuses[0]!),
    owner_id: row.patch.owner_id ?? null,
    attributes,
  }
}
async function inspect(
  tx: Tx,
  actor: Context,
  type: AssetType,
  original: AssetSummary | undefined,
  command: AssetInput | AssetPatch,
  match: AssetPreview['match'],
  row?: Incoming,
  error?: string,
): Promise<Candidate> {
  const bind = !!row && match !== 'EXTERNAL_ID'
  const preview: AssetPreview = {
    external_id: row?.external_id ?? null,
    serial_number: row?.serial ?? null,
    match,
    action: 'CONFLICT',
    asset_id: original?.id ?? null,
    before: original ? snapshot(original) : null,
    after: null,
    normalized: row?.normalized ?? [],
  }
  const candidate: Candidate = {
    preview,
    type,
    error: row?.error ?? error ?? null,
    version: original?.version ?? null,
    bind,
    command,
  }
  if (!candidate.error) {
    try {
      preview.after = await previewAsset(tx, actor, command, original?.id, original?.version)
      preview.action = !original
        ? 'CREATE'
        : !isDeepStrictEqual(preview.before, preview.after)
          ? 'UPDATE'
          : bind
            ? 'LINK'
            : 'UNCHANGED'
    } catch (cause) {
      if (!(cause instanceof Problem)) throw cause
      candidate.error = cause.errors?.[0]?.code ?? cause.code
    }
  }
  return candidate
}

function conflict(candidate: Candidate, code: string) {
  candidate.preview.action = 'CONFLICT'
  candidate.error ??= code
}
function disambiguate(rows: Candidate[]) {
  duplicates(
    rows,
    (item) => item.preview.asset_id,
    (item) => conflict(item, 'MATCH_CONFLICT'),
  )
  duplicates(
    rows,
    (item) => item.preview.after?.asset_key.toLowerCase(),
    (item) => conflict(item, 'DUPLICATE_ASSET_KEY'),
  )
  const unique = new Map<string, Candidate>()
  for (const row of rows) {
    if (!row.preview.after) continue
    for (const entry of distinctValues(row.type, row.preview.after.attributes)) {
      const key = entry.attribute_id + '/' + entry.normalized
      const previous = unique.get(key)
      if (previous) {
        conflict(row, 'DUPLICATE_VALUE')
        conflict(previous, 'DUPLICATE_VALUE')
      } else unique.set(key, row)
    }
  }
  return rows
}

export async function inspectImport(
  tx: Tx,
  actor: Context,
  sourceId: string,
  type: AssetType,
  rows: Incoming[],
) {
  const serialField = type.attributes.find((a) => a.key === 'serial_number' && a.is_unique)
  const serials = rows.flatMap((row) => (row.serial ? [row.serial] : []))
  const matched =
    serialField && serials.length
      ? await tx
          .selectFrom('asset_unique_values')
          .where('type_id', '=', type.id)
          .where('attribute_id', '=', serialField.id)
          .where('normalized', 'in', serials)
          .select(['asset_id', 'normalized'])
          .execute()
      : []
  const keys = await tx
    .selectFrom('asset_source_keys')
    .where('source_id', '=', sourceId)
    .where((eb) =>
      eb.or([
        eb(
          'external_id',
          'in',
          rows.map((row) => row.external_id),
        ),
        ...(matched.length
          ? [
              eb(
                'asset_id',
                'in',
                matched.map((v) => v.asset_id),
              ),
            ]
          : []),
      ]),
    )
    .select(['asset_id', 'external_id'])
    .execute()
  const byKey = new Map(keys.map((k) => [k.external_id, k.asset_id]))
  const byAsset = new Map(keys.map((k) => [k.asset_id, k.external_id]))
  const bySerial = new Map(matched.map((k) => [k.normalized, k.asset_id]))
  const targets = await assetsById(tx, actor, [...new Set([...byAsset.keys(), ...bySerial.values()])])
  const originals = new Map(targets.map((v) => [v.id, v]))
  const choices: Candidate[] = []
  for (const row of rows) {
    const known = byKey.get(row.external_id)
    const serialized = row.serial ? bySerial.get(row.serial) : undefined
    const id = known ?? serialized
    const original = id ? originals.get(id) : undefined
    let error: string | undefined
    // A known external key always wins the lookup but must agree with the
    // serial. A serial may bootstrap an unbound identity only once per source.
    if (id && !original) error = 'NOT_FOUND'
    else if (original && original.type_id !== type.id) error = 'TYPE_CONFLICT'
    else if (known && serialized && known !== serialized) error = 'MATCH_CONFLICT'
    else if (serialized && byAsset.has(serialized) && byAsset.get(serialized) !== row.external_id)
      error = 'SERIAL_CONFLICT'
    else if (
      original &&
      row.serial &&
      original.attributes.serial_number &&
      original.attributes.serial_number !== row.serial
    )
      error = 'SERIAL_CHANGED'
    else if (!known && original && row.patch.asset_key && original.asset_key !== row.patch.asset_key)
      error = 'MATCH_CONFLICT'
    choices.push(
      await inspect(
        tx,
        actor,
        type,
        original,
        original ? row.patch : addition(type, row),
        known ? 'EXTERNAL_ID' : serialized ? 'SERIAL_NUMBER' : 'NONE',
        row,
        error,
      ),
    )
  }
  return disambiguate(choices)
}
export async function inspectBulk(tx: Tx, actor: Context, schema: AssetSchema, body: AssetBulk) {
  const selected = await assetsById(tx, actor, body.asset_ids)
  if (
    selected.length !== body.asset_ids.length ||
    selected.some((v) => !v.can_write || v.schema_id !== schema.id)
  )
    throw new Problem('NOT_FOUND')
  const rows: Candidate[] = []
  for (const record of selected) {
    const type = schema.types.find((t) => t.id === record.type_id)!
    rows.push(await inspect(tx, actor, type, record, body.changes, 'SELECTION'))
  }
  return disambiguate(rows)
}
