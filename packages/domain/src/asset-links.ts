import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { AssetLinkGroup, AssetLinkInput, AssetLinkQuery } from '../../contracts/src/assets.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { paging } from './members.js'
import { requireAsset, requireAssetSchema, assetLinkVisible } from './asset-access.js'
import { assetsById, getAsset, assetBump, recordAsset } from './assets.js'

export async function listAssetLinks(
  tx: Tx,
  actor: Context,
  secret: string,
  id: string,
  query: AssetLinkQuery,
) {
  const source = await requireAsset(tx, actor, id)
  const page = paging(actor, secret, 'asset.links', { ...query, id: source.id, version: source.version })
  const last = page.position<{ id: string }>()
  const own = sql`${source.id}::uuid`
  const out = sql`l.source_id=${own}`,
    incoming = sql`l.target_id=${own}`
  const predicate =
    query.direction === 'OUT' ? out : query.direction === 'IN' ? incoming : sql`(${out} or ${incoming})`
  const { rows } = await sql<{ id: string; edges: AssetLinkGroup['edges'] }>`with neighbors as (
 select case when ${out} then l.target_id else l.source_id end as peer,
  l.id,l.kind,l.attribute_id,case when ${out} then 'OUT' else 'IN' end as direction
 from public.asset_links l where ${predicate} and ${assetLinkVisible(actor)}
 )
 select peer as id,jsonb_agg(jsonb_build_object('id',id,'kind',kind,'direction',direction,
  'managed',attribute_id is not null) order by direction,kind,id) as edges
 from neighbors ${last ? sql`where peer>${last.id}::uuid` : sql``}
 group by peer order by peer limit ${page.size + 1}`.execute(tx)
  const grouped = new Map(rows.map((row) => [row.id, row.edges]))
  const peers = await assetsById(
    tx,
    actor,
    rows.map((row) => row.id),
  )
  return page.finish(
    peers.map((asset) => ({ asset, edges: grouped.get(asset.id)! })),
    (row) => ({ id: row.asset.id }),
  )
}

export async function linkAssets(
  tx: Tx,
  actor: Context,
  id: string,
  input: AssetLinkInput,
  version?: number,
  secret?: string,
) {
  const source = await requireAsset(tx, actor, id, 'write', true)
  checkVersion(source.version, version)
  if (source.id === input.target_id.toLowerCase()) invalid('target_id', 'SELF_REFERENCE')
  const target = await requireAsset(tx, actor, input.target_id)
  const schema = await requireAssetSchema(tx, actor, source.schema_id, 'write')
  if (!schema.link_kinds.includes(input.kind)) invalid('kind', 'UNKNOWN_LINK')
  const inserted = await tx
    .insertInto('asset_links')
    .values({
      tenant_id: actor.tenant_id,
      source_id: source.id,
      target_id: target.id,
      kind: input.kind,
      attribute_id: null,
    })
    .onConflict((c) => c.doNothing())
    .returning('id')
    .executeTakeFirst()
  if (!inserted) throw new Problem('CONFLICT')
  const updated = await tx
    .updateTable('assets')
    .set(assetBump)
    .where('id', '=', source.id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await recordAsset(tx, actor, updated, 'LINKED')
  return getAsset(tx, actor, id, secret)
}
export async function unlinkAssets(tx: Tx, actor: Context, id: string, linkId: string, version?: number) {
  const source = await requireAsset(tx, actor, id, 'write', true)
  checkVersion(source.version, version)
  const link = await tx
    .selectFrom('asset_links as l')
    .select('l.attribute_id')
    .where('l.id', '=', linkId)
    .where('l.source_id', '=', source.id)
    .where(assetLinkVisible(actor))
    .executeTakeFirst()
  if (!link) throw new Problem('NOT_FOUND')
  if (link.attribute_id) throw new Problem('CONFLICT')
  await tx.deleteFrom('asset_links').where('id', '=', linkId).execute()
  const updated = await tx
    .updateTable('assets')
    .set(assetBump)
    .where('id', '=', source.id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await recordAsset(tx, actor, updated, 'UNLINKED')
}
