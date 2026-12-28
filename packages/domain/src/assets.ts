import { isDeepStrictEqual } from 'node:util'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { AssetChanges, AssetRow } from '../../db/src/assets-schema.js'
import type {
  AssetInput,
  AssetPatch,
  AssetEvent,
  AssetType,
  AssetAttribute,
  AssetScalar,
} from '../../contracts/src/assets.js'
import type { Context } from './context.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { Problem } from './errors.js'
import { getAsset } from './asset-read.js'
import { distinctValues, resolveAssetInput } from './asset-values.js'
export { previewAsset } from './asset-values.js'
export { getAsset, assetsById, listAssets } from './asset-read.js'

export const assetBump = { version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` }
export async function recordAsset(
  tx: Tx,
  actor: Context,
  row: AssetRow,
  action: AssetEvent,
  changes: AssetChanges = {},
) {
  const tenant_id = actor.tenant_id,
    actor_id = actor.user_id,
    asset_id = row.id
  await tx
    .insertInto('asset_history')
    .values({ tenant_id, asset_id, actor_id, version: row.version, action, changes })
    .execute()
  const event_type = 'asset.' + action.toLowerCase()
  await audit(tx, actor, {
    target_type: 'asset',
    target_id: asset_id,
    action: event_type,
    changes: { version: Number(row.version) },
  })
  await emitEvent(tx, {
    tenant_id,
    actor_id,
    aggregate_type: 'asset',
    aggregate_id: asset_id,
    aggregate_version: row.version,
    event_type,
    correlation_id: actor.trace_id,
  })
}

function changesFor(old: AssetRow | null, current: AssetRow, types: AssetType[]) {
  const changes: AssetChanges = {}
  function diff(key: string, before?: AssetScalar | null, after?: AssetScalar | null) {
    if ((before ?? null) !== (after ?? null)) changes[key] = { before: before ?? null, after: after ?? null }
  }
  for (const key of ['asset_key', 'status', 'type_id', 'owner_id'] as const)
    diff(key, old?.[key], current[key])
  for (const type of types) {
    if (type.id !== old?.type_id && type.id !== current.type_id) continue
    for (const field of type.attributes) {
      const key = (field.restricted ? 'restricted.' : 'attr.') + field.id
      diff(
        key,
        type.id === old?.type_id && Object.hasOwn(old.attributes, field.key)
          ? old.attributes[field.key]
          : null,
        type.id === current.type_id && Object.hasOwn(current.attributes, field.key)
          ? current.attributes[field.key]
          : null,
      )
    }
  }
  return changes
}

function references(fields: AssetAttribute[], item: AssetRow) {
  return fields.flatMap((field) =>
    field.kind === 'OBJECT' && typeof item.attributes[field.key] === 'string'
      ? [
          {
            tenant_id: item.tenant_id,
            source_id: item.id,
            target_id: String(item.attributes[field.key]),
            kind: 'attr.' + field.key,
            attribute_id: field.id,
          },
        ]
      : [],
  )
}
export async function saveAsset(
  tx: Tx,
  actor: Context,
  source: AssetInput | AssetPatch,
  id?: string,
  version?: number,
  secret?: string,
) {
  const { input, schema, type, original } = await resolveAssetInput(tx, actor, source, id, version, true)
  if (
    original &&
    original.status === input.status &&
    original.asset_key === input.asset_key &&
    original.type_id === input.type_id &&
    original.owner_id === input.owner_id &&
    isDeepStrictEqual(original.attributes, input.attributes)
  )
    return getAsset(tx, actor, original.id, secret)
  const tenant_id = actor.tenant_id
  try {
    const sameType = original?.type_id === type.id
    const unique = distinctValues(type, input.attributes)
    const oldKeys = new Map(
      (sameType ? distinctValues(type, original.attributes) : []).map((entry) => [
        entry.attribute_id,
        entry.normalized,
      ]),
    )
    const changedKeys = unique.filter((entry) => oldKeys.get(entry.attribute_id) !== entry.normalized)
    const changedRefs = sameType
      ? type.attributes.filter(
          (field) =>
            field.kind === 'OBJECT' && original.attributes[field.key] !== input.attributes[field.key],
        )
      : type.attributes
    if (original) {
      const drop = tx.deleteFrom('asset_unique_values').where('asset_id', '=', original.id)
      const unlink = tx
        .deleteFrom('asset_links')
        .where('source_id', '=', original.id)
        .where('attribute_id', 'is not', null)
      if (sameType) {
        const obsolete = [...oldKeys].filter(
          ([key, value]) => !unique.some((field) => field.attribute_id === key && field.normalized === value),
        )
        if (obsolete.length)
          await drop
            .where(
              'attribute_id',
              'in',
              obsolete.map(([id]) => id),
            )
            .execute()
        if (changedRefs.length)
          await unlink
            .where(
              'attribute_id',
              'in',
              changedRefs.map((field) => field.id),
            )
            .execute()
      } else {
        await drop.execute()
        await unlink.execute()
      }
    }
    const saved = original
      ? await tx
          .updateTable('assets')
          .set({ ...input, ...assetBump })
          .where('id', '=', original.id)
          .returningAll()
          .executeTakeFirstOrThrow()
      : await tx
          .insertInto('assets')
          .values({ tenant_id, schema_id: schema.id, ...input })
          .returningAll()
          .executeTakeFirstOrThrow()
    if (changedKeys.length)
      await tx
        .insertInto('asset_unique_values')
        .values(changedKeys.map((value) => ({ tenant_id, type_id: type.id, asset_id: saved.id, ...value })))
        .execute()
    const links = references(changedRefs, saved)
    if (links.length) await tx.insertInto('asset_links').values(links).execute()
    await recordAsset(
      tx,
      actor,
      saved,
      original ? 'UPDATED' : 'CREATED',
      changesFor(original, saved, schema.types),
    )
    return await getAsset(tx, actor, saved.id, secret)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '23505') throw new Problem('CONFLICT')
    throw error
  }
}
