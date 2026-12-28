import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/assets-schema.js'
import {
  assetSchemaInput,
  type AssetSchemaInput,
  type AssetType,
  type AssetAttribute,
  type AssetScalar,
} from '../../contracts/src/assets.js'
import type { Context } from './context.js'
import { lockAccess, invalidateAccess } from './access.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { requireAssetProject, requireAssetSchema } from './asset-access.js'
import { normalizeUnique } from './asset-values.js'

const update = { version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` }
type Field = Omit<AssetAttribute, 'id'>
function unique(keys: string[], field: string) {
  if (new Set(keys).size !== keys.length) invalid(field, 'DUPLICATE_KEY')
}
function definition(source: AssetSchemaInput) {
  const parsed = assetSchemaInput.safeParse(source)
  if (!parsed.success) invalid('schema', 'INVALID_SCHEMA')
  const input = parsed.data
  unique(input.link_kinds, 'link_kinds')
  unique(
    input.types.map((t) => t.key),
    'types',
  )
  for (const type of input.types) {
    unique(type.statuses, 'statuses')
    if (
      type.statuses.includes('ASSIGNED') &&
      (!type.statuses.includes('AVAILABLE') || !type.statuses.includes('REPAIR'))
    )
      invalid('statuses', 'LOAN_STATES_REQUIRED')
    unique(
      type.attributes.map((a) => a.key),
      'attributes',
    )
    for (const field of type.attributes) {
      if (field.key === 'serial_number' && (!field.is_unique || field.kind !== 'TEXT'))
        invalid('serial_number', 'SERIAL_UNIQUE_TEXT')
      unique(field.options, 'options')
      if ((field.kind === 'ENUM') !== field.options.length > 0) invalid('options', 'INVALID_OPTIONS')
    }
  }
  return input
}
async function rebuildUnique(tx: Tx, actor: Context, typeId: string, field: AssetAttribute) {
  let cursor: string | undefined
  for (;;) {
    let page = tx
      .selectFrom('assets')
      .select(['id', sql<AssetScalar>`attributes->${field.key}::text`.as('value')])
      .where('type_id', '=', typeId)
      .where(sql<boolean>`attributes ? ${field.key}`)
    if (cursor) page = page.where('id', '>', cursor)
    const rows = await page.orderBy('id').limit(300).execute()
    if (!rows.length) return
    await tx
      .insertInto('asset_unique_values')
      .values(
        rows.map((row) => ({
          tenant_id: actor.tenant_id,
          type_id: typeId,
          attribute_id: field.id,
          asset_id: row.id,
          normalized: normalizeUnique(field, row.value),
        })),
      )
      .execute()
    cursor = rows.at(-1)!.id
  }
}
async function editFields(
  tx: Tx,
  actor: Context,
  typeId: string,
  previous: AssetAttribute[],
  fields: Field[],
  canWrite: boolean,
) {
  const values = tx.selectFrom('assets').select('id').where('type_id', '=', typeId)
  for (const old of previous) {
    const next = fields.find((field) => field.key === old.key)
    if (!canWrite && old.restricted && !next?.restricted) throw new Problem('FORBIDDEN')
    if (next?.kind === old.kind) continue
    if (await values.where(sql<boolean>`attributes ? ${old.key}`).executeTakeFirst())
      throw new Problem('CONFLICT')
    // У старого типа могут оставаться записи истории в ином формате.
    // Новое поле получает собственный UUID и не наследует их видимость.
    await tx.deleteFrom('asset_attributes').where('id', '=', old.id).execute()
  }
  for (const field of fields) {
    const old = previous.find((row) => row.key === field.key && row.kind === field.kind)
    if (
      field.required &&
      !old?.required &&
      (await values.where(sql<boolean>`not(attributes ? ${field.key})`).executeTakeFirst())
    )
      throw new Problem('CONFLICT')
    if (old && field.kind === 'ENUM' && old.options.some((option) => !field.options.includes(option))) {
      if (
        await values
          .where(
            sql<boolean>`attributes ? ${field.key} and not ((attributes->>${field.key}::text)=any(${field.options}::text[]))`,
          )
          .executeTakeFirst()
      )
        throw new Problem('CONFLICT')
    }
    const row = old
      ? await tx
          .updateTable('asset_attributes')
          .set({ ...field, ...update })
          .where('id', '=', old.id)
          .returning('id')
          .executeTakeFirstOrThrow()
      : await tx
          .insertInto('asset_attributes')
          .values({ ...field, type_id: typeId, tenant_id: actor.tenant_id })
          .returning('id')
          .executeTakeFirstOrThrow()
    if (old?.is_unique && !field.is_unique)
      await tx.deleteFrom('asset_unique_values').where('attribute_id', '=', row.id).execute()
    if (field.is_unique && old && !old.is_unique)
      await rebuildUnique(tx, actor, typeId, { ...field, id: row.id })
  }
}

async function editTypes(
  tx: Tx,
  actor: Context,
  schemaId: string,
  previous: AssetType[],
  types: AssetSchemaInput['types'],
  canWrite: boolean,
) {
  for (const old of previous) {
    if (types.some((t) => t.key === old.key)) continue
    if (!canWrite && old.attributes.some((a) => a.restricted)) throw new Problem('FORBIDDEN')
    if (await tx.selectFrom('assets').select('id').where('type_id', '=', old.id).executeTakeFirst())
      throw new Problem('CONFLICT')
    await tx.deleteFrom('asset_types').where('id', '=', old.id).execute()
  }
  for (const { attributes, ...type } of types) {
    const before = previous.find((t) => t.key === type.key)
    if (before && before.statuses.some((status) => !type.statuses.includes(status))) {
      const incompatible = await tx
        .selectFrom('assets')
        .select('id')
        .where('type_id', '=', before.id)
        .where('status', 'not in', type.statuses)
        .executeTakeFirst()
      if (incompatible) throw new Problem('CONFLICT')
    }
    const row = before
      ? await tx
          .updateTable('asset_types')
          .set({ ...type, ...update })
          .where('id', '=', before.id)
          .returning('id')
          .executeTakeFirstOrThrow()
      : await tx
          .insertInto('asset_types')
          .values({ ...type, schema_id: schemaId, tenant_id: actor.tenant_id })
          .returning('id')
          .executeTakeFirstOrThrow()
    await editFields(tx, actor, row.id, before?.attributes ?? [], attributes, canWrite)
  }
}
export async function saveAssetSchema(
  tx: Tx,
  actor: Context,
  source: AssetSchemaInput,
  id?: string,
  version?: number,
) {
  const input = definition(source)
  await lockAccess(tx, actor)
  const { types, ...schema } = input
  const grant = await requireAssetProject(tx, actor, schema.project_id, 'manage')
  const prior = id ? await requireAssetSchema(tx, actor, id, 'manage') : null
  if (prior) {
    checkVersion(prior.version, version)
    if (prior.project_id !== schema.project_id.toLowerCase()) invalid('project_id', 'IMMUTABLE')
    const removed = prior.link_kinds.filter((kind) => !schema.link_kinds.includes(kind))
    if (
      removed.length &&
      (await tx
        .selectFrom('asset_links as l')
        .innerJoin('assets as a', 'a.id', 'l.source_id')
        .select('l.id')
        .where('a.schema_id', '=', prior.id)
        .where('l.kind', 'in', removed)
        .executeTakeFirst())
    )
      throw new Problem('CONFLICT')
  }
  const tenant_id = actor.tenant_id
  try {
    const row = prior
      ? await tx
          .updateTable('asset_schemas')
          .set({ ...schema, ...update })
          .where('id', '=', prior.id)
          .returning(['id', 'version'])
          .executeTakeFirstOrThrow()
      : await tx
          .insertInto('asset_schemas')
          .values({ tenant_id, ...schema })
          .returning(['id', 'version'])
          .executeTakeFirstOrThrow()
    await editTypes(tx, actor, row.id, prior?.types ?? [], types, grant.can_write)
    if (prior) await invalidateAccess(tx, actor)
    const action = prior ? 'asset_schema.updated' : 'asset_schema.created'
    await audit(tx, actor, {
      target_type: 'asset_schema',
      target_id: row.id,
      action,
      changes: { version: Number(row.version) },
    })
    await emitEvent(tx, {
      tenant_id,
      actor_id: actor.user_id,
      aggregate_type: 'asset_schema',
      aggregate_id: row.id,
      aggregate_version: row.version,
      event_type: action,
      correlation_id: actor.trace_id,
    })
    return requireAssetSchema(tx, actor, row.id, 'manage')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '23505') throw new Problem('CONFLICT')
    throw error
  }
}
