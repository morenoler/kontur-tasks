import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { AssetRow, AssetChanges } from '../../db/src/assets-schema.js'
import type {
  AssetSummary,
  Asset,
  AssetInput,
  AssetPageQuery,
  AssetQuery,
  AssetHistory,
  AssetSchema,
} from '../../contracts/src/assets.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import {
  requireAsset,
  requireRegistry,
  requireAssetSchema,
  assetVisible,
  assetWritable,
  assetUserVisible,
  assetOwnerVisible,
  loanVisible,
} from './asset-access.js'
import { paging } from './members.js'
import { issueVisible } from './permissions.js'

// Подмена значения на SQL NULL выполняется до применения фильтров.
// Недоступные поля, пользователи и ссылки не попадают в карточку.
export function projectedAttributes(actor: Context, alias = 'a') {
  const a = sql.id(alias)
  return sql<
    AssetInput['attributes']
  >`(select coalesce(jsonb_object_agg(f.key,${a}.attributes->f.key),'{}'::jsonb)
   from public.asset_attributes f
   join public.asset_schemas sc on sc.id=${a}.schema_id and sc.tenant_id=f.tenant_id
   where f.tenant_id=${a}.tenant_id and f.type_id=${a}.type_id and ${a}.attributes ? f.key
     and (not f.restricted or ${assetWritable(actor, alias)})
     and case
       when f.kind='USER' then ${assetUserVisible(actor, sql`(${a}.attributes->>f.key)`, sql`sc.project_id`)}
       when f.kind='OBJECT' then exists(select from public.assets obj
         where obj.id=(${a}.attributes->>f.key)::uuid and ${assetVisible(actor, 'obj')})
       else true end)`
}
export async function assetsById(tx: Tx, actor: Context, ids: readonly string[]): Promise<AssetSummary[]> {
  await requireRegistry(tx, actor)
  if (!ids.length) return []
  const rows = await tx
    .selectFrom('assets as a')
    .innerJoin('asset_schemas as s', 's.id', 'a.schema_id')
    .innerJoin('asset_types as t', 't.id', 'a.type_id')
    .leftJoin('users as u', (j) => j.onRef('u.id', '=', 'a.owner_id').on(assetOwnerVisible(actor)))
    .select([
      'a.id',
      'a.schema_id',
      'a.type_id',
      'a.asset_key',
      'a.status',
      's.project_id',
      'u.id as owner_id',
      'u.name as owner_name',
      't.name as type_name',
      't.key as type_key',
      sql<number>`a.version::float8`.as('version'),
      assetWritable(actor).as('can_write'),
      projectedAttributes(actor).as('attributes'),
    ])
    .where(assetVisible(actor))
    .where('a.id', 'in', ids)
    .execute()
  const indexed = new Map(rows.map((row) => [row.id, row]))
  return ids.flatMap((id) => indexed.get(id.toLowerCase()) ?? [])
}

export async function listAssets(tx: Tx, actor: Context, secret: string, query: AssetQuery) {
  await requireRegistry(tx, actor)
  let rows = tx.selectFrom('assets as a').select('a.id').where(assetVisible(actor))
  if (query.schema_id) {
    await requireAssetSchema(tx, actor, query.schema_id)
    rows = rows.where('a.schema_id', '=', query.schema_id)
  }
  if (query.type_id) rows = rows.where('a.type_id', '=', query.type_id)
  if (query.q) rows = rows.where(sql<boolean>`strpos(lower(a.asset_key),${query.q.toLowerCase()})>0`)
  const page = paging(actor, secret, 'asset.list', query)
  const current = page.position<{ key: string; id: string }>()
  if (current) rows = rows.where(sql<boolean>`(a.asset_key,a.id)>(${current.key},${current.id}::uuid)`)
  const found = await rows
    .orderBy('a.asset_key')
    .orderBy('a.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(
    await assetsById(
      tx,
      actor,
      found.map((row) => row.id),
    ),
    ({ asset_key, id }) => ({ key: asset_key, id }),
  )
}

async function visibleChanges(tx: Tx, actor: Context, schema: AssetSchema, pages: AssetChanges[]) {
  const attributes = new Map(
    schema.types.flatMap((type) => type.attributes.map((field) => [field.id, field] as const)),
  )
  const users = new Set<string>(),
    objects = new Set<string>()
  const changes = pages.map((page) =>
    Object.entries(page).flatMap(([name, value]) => {
      const [prefix, fieldId] = name.split('.')
      const field = fieldId ? attributes.get(fieldId) : undefined
      if (fieldId && (!field || (prefix === 'restricted' && !schema.can_write))) return []
      const refs =
        name === 'owner_id' || field?.kind === 'USER' ? users : field?.kind === 'OBJECT' ? objects : null
      if (refs) for (const id of [value.before, value.after]) if (typeof id === 'string') refs.add(id)
      return [{ key: field ? 'attr.' + field.key : name, ...value, refs }]
    }),
  )
  const visibleUsers = users.size
    ? await tx
        .selectFrom('users as u')
        .select('u.id')
        .where('u.id', 'in', [...users])
        .where(assetUserVisible(actor, sql`u.id`, sql`${schema.project_id}`))
        .execute()
    : []
  const visibleAssets = objects.size
    ? await tx
        .selectFrom('assets as a')
        .select('a.id')
        .where('a.id', 'in', [...objects])
        .where(assetVisible(actor))
        .execute()
    : []
  users.clear()
  objects.clear()
  for (const row of visibleUsers) users.add(row.id)
  for (const row of visibleAssets) objects.add(row.id)
  return changes.map((items) =>
    items.flatMap(({ refs, ...change }) => {
      if (refs && [change.before, change.after].some((v) => typeof v === 'string' && !refs.has(v))) return []
      return [change]
    }),
  )
}

export async function assetHistory(
  tx: Tx,
  actor: Context,
  secret: string,
  id: string,
  query: AssetPageQuery,
  verified?: AssetRow,
) {
  const item = verified ?? (await requireAsset(tx, actor, id))
  const schema = await requireAssetSchema(tx, actor, item.schema_id)
  const page = paging(actor, secret, 'asset.history', {
    limit: 20,
    ...query,
    id,
    schema_version: schema.version,
  })
  const last = page.position<{ version: number }>()
  let rows = tx
    .selectFrom('asset_history as h')
    .innerJoin('users as u', 'u.id', 'h.actor_id')
    .select(['h.id', 'h.action', 'h.version', 'h.changes', 'h.created_at', 'u.id as user_id', 'u.name'])
    .where('h.asset_id', '=', item.id)
  if (last) rows = rows.where('h.version', '<', String(last.version))
  const history = await rows
    .orderBy('h.version', 'desc')
    .limit(page.size + 1)
    .execute()
  const approved = await visibleChanges(
    tx,
    actor,
    schema,
    history.map((row) => row.changes),
  )
  return page.finish<AssetHistory>(
    history.map((row, index) => ({
      id: row.id,
      action: row.action,
      version: Number(row.version),
      actor: { id: row.user_id, name: row.name },
      created_at: row.created_at.toISOString(),
      changes: approved[index]!,
    })),
    ({ version }) => ({ version }),
  )
}

export async function assetIssues(
  tx: Tx,
  actor: Context,
  secret: string,
  id: string,
  query: AssetPageQuery,
  verified?: AssetRow,
) {
  const item = verified ?? (await requireAsset(tx, actor, id))
  const page = paging(actor, secret, 'asset.issues', { limit: 20, ...query, id })
  const last = page.position<{ key: string; id: string }>()
  let rows = tx
    .selectFrom('issue_assets as field')
    .innerJoin('issues as i', 'i.id', 'field.issue_id')
    .select(['i.id', 'i.key', 'i.summary'])
    .where('field.asset_id', '=', item.id)
    .where(issueVisible(actor))
  if (last) rows = rows.where(sql<boolean>`(i.key,i.id)>(${last.key},${last.id}::uuid)`)
  const issues = await rows
    .orderBy('i.key')
    .orderBy('i.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(issues, ({ key, id }) => ({ key, id }))
}

export async function getAsset(
  tx: Tx,
  actor: Context,
  id: string,
  secret: string = randomUUID(),
): Promise<Asset> {
  const raw = await requireAsset(tx, actor, id)
  const [summary] = await assetsById(tx, actor, [raw.id])
  if (!summary) throw new Problem('NOT_FOUND')
  const current =
    summary.status === 'ASSIGNED'
      ? await tx
          .selectFrom('asset_loans as loan')
          .select(['loan.id', 'loan.request_id', 'loan.created_at'])
          .where('loan.asset_id', '=', raw.id)
          .where('loan.returned_at', 'is', null)
          .where(loanVisible(actor, 'loan', false))
          .executeTakeFirst()
      : null
  const first = { limit: 20 }
  return {
    ...summary,
    active_loan: current
      ? { ...current, recipient_id: summary.owner_id, created_at: current.created_at.toISOString() }
      : null,
    history: await assetHistory(tx, actor, secret, id, first, raw),
    issues: await assetIssues(tx, actor, secret, id, first, raw),
  }
}
