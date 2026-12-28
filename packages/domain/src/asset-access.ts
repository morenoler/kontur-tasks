import { sql, type RawBuilder } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { AssetRow, AssetSchemaRow } from '../../db/src/assets-schema.js'
import type { AssetSchema, AssetSchemaQuery, AssetSearchQuery } from '../../contracts/src/assets.js'

import type { Context } from './context.js'
import { Problem } from './errors.js'
import { requireFeature } from './features.js'
import { paging } from './members.js'
import { internalMember } from './teams.js'
import { issueVisible, projectVisible, requireProject } from './permissions.js'

type Access = 'read' | 'write' | 'manage'
type Principal = Pick<Context, 'tenant_id' | 'user_id'>
export async function requireRegistry(tx: Tx, actor: Context) {
  internalMember(actor)
  await requireFeature(tx, actor, 'ASSETS')
}
export async function requireAssetProject(
  tx: Tx,
  actor: Context,
  projectId: string,
  action: Access = 'read',
) {
  await requireRegistry(tx, actor)
  const grant = await requireProject(tx, actor, projectId)
  if (grant.archived_at) throw new Problem('NOT_FOUND')
  const can_manage = grant.role === 'project_admin' && grant.permissions.includes('project.configure')
  const can_write = grant.permissions.includes('asset.write')
  if ((action === 'manage' && !can_manage) || (action === 'write' && !can_write))
    throw new Problem('FORBIDDEN')
  return { can_manage, can_write }
}

export function assetVisible(ctx: Principal, alias = 'a') {
  const a = sql.id(alias)
  return sql<boolean>`(${a}.tenant_id=${ctx.tenant_id}::uuid and exists(
   select from public.asset_schemas av_schema
   join public.projects av_project on av_project.tenant_id=av_schema.tenant_id and av_project.id=av_schema.project_id
   join public.project_access av_acl on av_acl.tenant_id=av_schema.tenant_id and av_acl.project_id=av_schema.project_id
   where av_schema.tenant_id=${a}.tenant_id and av_schema.id=${a}.schema_id
    and av_project.archived_at is null and av_acl.user_id=${ctx.user_id}::uuid and av_acl.role<>'guest'
 ))`
}
export function assetWritable(ctx: Principal, alias = 'a') {
  const a = sql.id(alias)
  return sql<boolean>`exists(select from public.asset_schemas aw_schema
    join public.project_access aw_acl on aw_acl.tenant_id=aw_schema.tenant_id and aw_acl.project_id=aw_schema.project_id
    where aw_schema.tenant_id=${a}.tenant_id and aw_schema.id=${a}.schema_id and aw_acl.user_id=${ctx.user_id}::uuid
      and aw_acl.role<>'guest' and 'asset.write'=any(aw_acl.allows) and not ('asset.write'=any(aw_acl.denies)))`
}
export function assetUserVisible(
  ctx: Principal,
  userId: RawBuilder<unknown>,
  projectId: RawBuilder<unknown>,
) {
  return sql<boolean>`exists(select from public.project_access au_acl
   join public.users au_user on au_user.id=au_acl.user_id
   where au_acl.tenant_id=${ctx.tenant_id}::uuid and au_acl.project_id=${projectId}::uuid
   and au_acl.user_id=${userId}::uuid and au_acl.role<>'guest'
   and not (au_user.rule_service or au_user.form_service))`
}

// Данные клиента доступны только сотруднику с правом читать соответствующее
// обращение. Внутреннему пользователю одного реестра они не раскрываются.
export function loanVisible(ctx: Principal, alias = 'loan', checkRecipient = true) {
  const l = sql.id(alias)
  return sql<boolean>`(public.module_enabled(${ctx.tenant_id}::uuid,'SERVICE') and exists(
  select from public.service_requests loan_req
  join public.issues loan_issue on loan_issue.tenant_id=loan_req.tenant_id and loan_issue.id=loan_req.issue_id
  join public.project_access loan_acl on loan_acl.tenant_id=loan_req.tenant_id and loan_acl.project_id=loan_req.project_id
  join public.customer_profiles loan_customer on loan_customer.tenant_id=loan_req.tenant_id and loan_customer.brand_id=loan_req.brand_id
  join public.memberships loan_member on loan_member.tenant_id=loan_req.tenant_id and loan_member.user_id=loan_customer.user_id
  join public.users loan_user on loan_user.id=loan_member.user_id
  where loan_req.tenant_id=${l}.tenant_id and loan_req.id=${l}.request_id and loan_customer.user_id=${l}.recipient_id
    ${checkRecipient ? sql`and loan_customer.active and loan_user.state='ACTIVE' and loan_member.state='ACTIVE'` : sql``}
    and loan_acl.user_id=${ctx.user_id}::uuid and loan_acl.role in ('agent','project_admin')
    and ${issueVisible(ctx, 'loan_issue')}))`
}

export function assetOwnerVisible(ctx: Principal, alias = 'a') {
  const a = sql.id(alias)
  const project = sql`(select own_schema.project_id from public.asset_schemas own_schema
  where own_schema.tenant_id=${a}.tenant_id and own_schema.id=${a}.schema_id)`
  return sql<boolean>`(${a}.owner_id is not null and case when ${a}.status='ASSIGNED' then
   exists(select from public.asset_loans own_loan where own_loan.tenant_id=${a}.tenant_id
   and own_loan.asset_id=${a}.id and own_loan.returned_at is null and own_loan.recipient_id=${a}.owner_id
   and ${loanVisible(ctx, 'own_loan')})
  else ${assetUserVisible(ctx, sql`${a}.owner_id`, project)} end)`
}
export function assetLinkVisible(ctx: Principal, alias = 'l') {
  const l = sql.id(alias)
  return sql<boolean>`exists(select from public.assets edge_source
  join public.assets edge_target on edge_target.tenant_id=edge_source.tenant_id
  where edge_source.tenant_id=${l}.tenant_id and edge_source.id=${l}.source_id and edge_target.id=${l}.target_id
    and ${assetVisible(ctx, 'edge_source')} and ${assetVisible(ctx, 'edge_target')}
    and (${l}.attribute_id is null or exists(select from public.asset_attributes edge_attr
      where edge_attr.tenant_id=edge_source.tenant_id and edge_attr.type_id=edge_source.type_id
        and edge_attr.id=${l}.attribute_id and (not edge_attr.restricted or ${assetWritable(ctx, 'edge_source')}))))`
}

export async function lockAssetAccess(tx: Tx, actor: Context) {
  const current = await tx
    .selectFrom('tenants')
    .select('access_revision')
    .where('id', '=', actor.tenant_id)
    .forShare()
    .executeTakeFirstOrThrow()
  if (current.access_revision !== actor.access_revision) throw new Problem('CONFLICT')
}
export async function requireAsset(
  tx: Tx,
  actor: Context,
  assetId: string,
  action: 'read' | 'write' = 'read',
  lock = false,
): Promise<AssetRow> {
  if (lock) await lockAssetAccess(tx, actor)
  await requireRegistry(tx, actor)
  const query = tx
    .selectFrom('assets as a')
    .selectAll('a')
    .where('a.id', '=', assetId)
    .where(assetVisible(actor))
  const row = await (lock ? query.forNoKeyUpdate('a') : query).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (action === 'write') {
    const project = await tx
      .selectFrom('asset_schemas')
      .select('project_id')
      .where('id', '=', row.schema_id)
      .executeTakeFirstOrThrow()
    await requireAssetProject(tx, actor, project.project_id, 'write')
  }
  return row
}
async function definitions(
  tx: Tx,
  actor: Context,
  schemas: AssetSchemaRow[],
  administration: boolean,
): Promise<AssetSchema[]> {
  if (!schemas.length) return []
  const ids = schemas.map((row) => row.id)
  const types = await tx
    .selectFrom('asset_types')
    .select(['id', 'key', 'name', 'statuses', 'schema_id'])
    .where('schema_id', 'in', ids)
    .orderBy('key')
    .execute()
  const fields = await tx
    .selectFrom('asset_attributes as f')
    .innerJoin('asset_types as t', 't.id', 'f.type_id')
    .select([
      'f.id',
      'f.key',
      'f.name',
      'f.kind',
      'f.required',
      'f.is_unique',
      'f.restricted',
      'f.options',
      'f.type_id',
    ])
    .where('t.schema_id', 'in', ids)
    .orderBy('f.key')
    .execute()
  const grants = new Map<string, Awaited<ReturnType<typeof requireAssetProject>>>()
  for (const id of new Set(schemas.map((s) => s.project_id)))
    grants.set(id, await requireAssetProject(tx, actor, id))
  const perType = new Map<string, AssetSchema['types'][number]['attributes']>()
  for (const { type_id, ...field } of fields) {
    const existing = perType.get(type_id) ?? []
    existing.push(field)
    perType.set(type_id, existing)
  }
  return schemas.map(({ id, project_id, key, name, link_kinds, version }) => {
    const grant = grants.get(project_id)!
    return {
      id,
      project_id,
      key,
      name,
      link_kinds,
      version: Number(version),
      ...grant,
      types: types
        .filter((row) => row.schema_id === id)
        .map((t) => ({
          id: t.id,
          key: t.key,
          name: t.name,
          statuses: t.statuses,
          attributes: (perType.get(t.id) ?? []).filter(
            (f) => !f.restricted || grant.can_write || (administration && grant.can_manage),
          ),
        })),
    }
  })
}
export async function requireAssetSchema(
  tx: Tx,
  actor: Context,
  schemaId: string,
  action: Access = 'read',
): Promise<AssetSchema> {
  const row = await tx.selectFrom('asset_schemas').selectAll().where('id', '=', schemaId).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  await requireAssetProject(tx, actor, row.project_id, action)
  return (await definitions(tx, actor, [row], action === 'manage'))[0]!
}
export async function getAssetSchema(tx: Tx, actor: Context, schemaId: string) {
  const row = await tx.selectFrom('asset_schemas').selectAll().where('id', '=', schemaId).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return (await definitions(tx, actor, [row], true))[0]!
}
export async function listAssetSchemas(tx: Tx, actor: Context, secret: string, query: AssetSchemaQuery) {
  await requireRegistry(tx, actor)
  const can_manage = query.project_id
    ? (await requireAssetProject(tx, actor, query.project_id)).can_manage
    : false
  const page = paging(actor, secret, 'asset.schemas', query)
  const cursor = page.position<{ key: string; id: string }>()
  let rows = tx
    .selectFrom('asset_schemas as s')
    .innerJoin('projects as p', 'p.id', 's.project_id')
    .selectAll('s')
    .where(projectVisible(actor, 'p', true))
  if (query.project_id) rows = rows.where('s.project_id', '=', query.project_id)
  if (cursor) rows = rows.where(sql<boolean>`(s.key,s.id)>(${cursor.key},${cursor.id}::uuid)`)
  const result = await rows
    .orderBy('s.key')
    .orderBy('s.id')
    .limit(page.size + 1)
    .execute()
  return {
    ...page.finish(await definitions(tx, actor, result, true), ({ key, id }) => ({ key, id })),
    can_manage,
  }
}
export async function assetUsers(
  tx: Tx,
  actor: Context,
  secret: string,
  schemaId: string,
  query: AssetSearchQuery,
) {
  const schema = await requireAssetSchema(tx, actor, schemaId)
  const page = paging(actor, secret, 'asset.users', { ...query, schemaId })
  const cursor = page.position<{ name: string; id: string }>()
  let rows = tx
    .selectFrom('users as u')
    .select(['u.id', 'u.name'])
    .where(assetUserVisible(actor, sql`u.id`, sql`${schema.project_id}`))
  if (query.q)
    rows = rows.where(
      sql<boolean>`strpos(lower(u.name COLLATE pg_catalog."pg_c_utf8"),${query.q.toLowerCase()})>0`,
    )
  if (cursor) rows = rows.where(sql<boolean>`(u.name,u.id)>(${cursor.name},${cursor.id}::uuid)`)
  return page.finish(
    await rows
      .orderBy('u.name')
      .orderBy('u.id')
      .limit(page.size + 1)
      .execute(),
    (person) => person,
  )
}
