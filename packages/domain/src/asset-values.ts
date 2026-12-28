import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { AssetRow } from '../../db/src/assets-schema.js'
import {
  assetInput,
  assetPatch,
  type AssetInput,
  type AssetPatch,
  type AssetType,
  type AssetAttribute,
  type AssetScalar,
} from '../../contracts/src/assets.js'
import { id } from '../../contracts/src/base.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { workDate } from './time.js'
import {
  requireAssetSchema,
  requireAsset,
  assetUserVisible,
  assetVisible,
  assetOwnerVisible,
  lockAssetAccess,
} from './asset-access.js'

export function normalizeSerial(value: string) {
  return value
    .normalize('NFKC')
    .replace(/[\s\p{Dash_Punctuation}]+/gu, '')
    .toUpperCase()
}
export function normalizeUnique(field: Pick<AssetAttribute, 'key' | 'kind'>, value: AssetScalar) {
  let normalized = String(value)
  if (typeof value === 'string' && field.kind === 'TEXT')
    normalized =
      field.key === 'serial_number' ? normalizeSerial(value) : value.normalize('NFKC').trim().toLowerCase()
  if (!normalized || Buffer.byteLength(normalized, 'utf8') > 1024)
    invalid('attributes.' + field.key, 'INVALID_UNIQUE_VALUE')
  return normalized
}
function scalar(field: AssetAttribute, value: AssetScalar): AssetScalar {
  const key = 'attributes.' + field.key
  switch (field.kind) {
    case 'TEXT': {
      if (typeof value !== 'string') invalid(key, 'EXPECTED_TEXT')
      const result = field.key === 'serial_number' ? normalizeSerial(value) : value.trim()
      if (!result || result.length > 4096) invalid(key, 'INVALID_TEXT')
      return result
    }
    case 'NUMBER':
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)
        invalid(key, 'EXPECTED_NUMBER')
      return value
    case 'BOOLEAN':
      if (typeof value !== 'boolean') invalid(key, 'EXPECTED_BOOLEAN')
      return value
    case 'ENUM':
      if (typeof value !== 'string' || !field.options.includes(value)) invalid(key, 'INVALID_OPTION')
      return value
    case 'DATE':
      if (typeof value !== 'string') invalid(key, 'EXPECTED_DATE')
      try {
        return workDate(value)
      } catch {
        return invalid(key, 'EXPECTED_DATE')
      }
    case 'USER':
    case 'OBJECT':
      if (typeof value !== 'string' || !id.safeParse(value).success) invalid(key, 'INVALID_REFERENCE')
      return value.toLowerCase()
  }
}

async function reference(tx: Tx, actor: Context, projectId: string, kind: 'USER' | 'OBJECT', value: string) {
  if (kind === 'OBJECT')
    return !!(await tx
      .selectFrom('assets as a')
      .select('a.id')
      .where('a.id', '=', value)
      .where(assetVisible(actor))
      .executeTakeFirst())
  return (
    await sql<{
      ok: boolean
    }>`select ${assetUserVisible(actor, sql`${value}`, sql`${projectId}`)} as ok`.execute(tx)
  ).rows[0]!.ok
}
async function checkBeforeEdit(
  tx: Tx,
  actor: Context,
  projectId: string,
  previous: AssetType,
  original: AssetRow,
  patch: AssetPatch,
  retype: boolean,
) {
  for (const f of previous.attributes) {
    if (
      !Object.hasOwn(original.attributes, f.key) ||
      (!retype && !Object.hasOwn(patch.attributes ?? {}, f.key))
    )
      continue
    const before = original.attributes[f.key]
    if (
      (f.kind === 'USER' || f.kind === 'OBJECT') &&
      !(await reference(tx, actor, projectId, f.kind, String(before)))
    )
      invalid('attributes.' + f.key, 'NOT_FOUND')
  }
}
export function distinctValues(type: AssetType, attributes: AssetInput['attributes']) {
  return type.attributes.flatMap((field) =>
    field.is_unique && Object.hasOwn(attributes, field.key)
      ? [{ attribute_id: field.id, normalized: normalizeUnique(field, attributes[field.key]!) }]
      : [],
  )
}
async function checkUnique(tx: Tx, schemaId: string, type: AssetType, input: AssetInput, assetId?: string) {
  let duplicate = tx
    .selectFrom('assets')
    .select('id')
    .where('schema_id', '=', schemaId)
    .where(sql<boolean>`lower(asset_key)=lower(${input.asset_key}::text COLLATE pg_catalog."pg_c_utf8")`)
  if (assetId) duplicate = duplicate.where('id', '!=', assetId)
  if (await duplicate.executeTakeFirst()) throw new Problem('CONFLICT')
  const fields = distinctValues(type, input.attributes)
  if (!fields.length) return
  let duplicates = tx
    .selectFrom('asset_unique_values')
    .select('attribute_id')
    .where('type_id', '=', type.id)
    .where((eb) => eb.or(fields.map((entry) => eb.and(entry))))
  if (assetId) duplicates = duplicates.where('asset_id', '!=', assetId)
  if (await duplicates.executeTakeFirst()) throw new Problem('CONFLICT')
}

export async function resolveAssetInput(
  tx: Tx,
  actor: Context,
  body: AssetInput | AssetPatch,
  assetId?: string,
  version?: number,
  write = false,
) {
  const parsed = (assetId ? assetPatch : assetInput).safeParse(body)
  if (!parsed.success) invalid('asset', 'INVALID_ASSET')
  const patch: AssetPatch = parsed.data
  if (write && !assetId) await lockAssetAccess(tx, actor)
  const original = assetId ? await requireAsset(tx, actor, assetId, 'write', write) : null
  if (original) checkVersion(original.version, version)
  const typeId = (patch.type_id ?? original!.type_id).toLowerCase()
  const source = await tx
    .selectFrom('asset_types')
    .select('schema_id')
    .where('id', '=', typeId)
    .executeTakeFirst()
  if (!source || (original && source.schema_id !== original.schema_id)) invalid('type_id', 'NOT_FOUND')
  const schema = await requireAssetSchema(tx, actor, source.schema_id, 'write')
  const type = schema.types.find((row) => row.id === typeId)
  if (!type) invalid('type_id', 'NOT_FOUND')
  const retype = !!original && type.id !== original.type_id
  const status = patch.status ?? original!.status
  const asset_key = (patch.asset_key ?? original!.asset_key).normalize('NFKC').trim()
  if (!asset_key || asset_key.length > 128) invalid('asset_key', 'INVALID_KEY')
  if (!type.statuses.includes(status)) invalid('status', 'INVALID_STATUS')
  const owner_id = patch.owner_id === undefined ? original!.owner_id : (patch.owner_id?.toLowerCase() ?? null)
  if (
    (status === 'ASSIGNED' && original?.status !== 'ASSIGNED') ||
    ((original?.status === 'ASSIGNED' || original?.status === 'RETIRED') &&
      (retype || status !== original.status || owner_id !== original.owner_id))
  )
    throw new Problem('CONFLICT')
  if (
    original?.owner_id &&
    original.owner_id !== owner_id &&
    !(await reference(tx, actor, schema.project_id, 'USER', original.owner_id))
  )
    invalid('owner_id', 'NOT_FOUND')
  if (
    owner_id &&
    owner_id !== original?.owner_id &&
    !(await reference(tx, actor, schema.project_id, 'USER', owner_id))
  )
    invalid('owner_id', 'NOT_FOUND')
  if (original)
    await checkBeforeEdit(
      tx,
      actor,
      schema.project_id,
      schema.types.find((row) => row.id === original.type_id)!,
      original,
      patch,
      retype,
    )
  const attributes: AssetInput['attributes'] = original && !retype ? { ...original.attributes } : {}
  for (const [key, value] of Object.entries(patch.attributes ?? {})) {
    const field = type.attributes.find((row) => row.key === key)
    if (!field) invalid('attributes.' + key, 'UNKNOWN_ATTRIBUTE')
    if (value === null) {
      delete attributes[key]
      continue
    }
    const typed = scalar(field, value)
    if (field.kind === 'USER' || field.kind === 'OBJECT') {
      if (field.kind === 'OBJECT' && typed === original?.id) invalid('attributes.' + key, 'SELF_REFERENCE')
      if (!(await reference(tx, actor, schema.project_id, field.kind, String(typed))))
        invalid('attributes.' + key, 'NOT_FOUND')
    }
    attributes[key] = typed
  }
  for (const field of type.attributes)
    if (field.required && !Object.hasOwn(attributes, field.key))
      invalid('attributes.' + field.key, 'REQUIRED')
  const input: AssetInput = { asset_key, type_id: type.id, status, owner_id, attributes }
  await checkUnique(tx, schema.id, type, input, original?.id)
  return { input, type, schema, original }
}
export async function previewAsset(
  tx: Tx,
  actor: Context,
  input: AssetInput | AssetPatch,
  id?: string,
  version?: number,
) {
  const result = await resolveAssetInput(tx, actor, input, id, version)
  if (result.original) {
    const { schema, original } = result
    // Предпросмотр импорта не должен раскрывать ранее сохранённую ссылку,
    // если оператор потерял доступ к получателю или соседнему реестру.
    const previous = schema.types.find((row) => row.id === original.type_id)!
    await checkBeforeEdit(tx, actor, schema.project_id, previous, original, input, true)
    if (
      original.owner_id &&
      !(await tx
        .selectFrom('assets as a')
        .select('a.id')
        .where('a.id', '=', original.id)
        .where(assetOwnerVisible(actor))
        .executeTakeFirst())
    )
      invalid('owner_id', 'NOT_FOUND')
  }
  return result.input
}
