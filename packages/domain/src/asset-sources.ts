import { sql, type Selectable } from 'kysely'
import type {} from '../../db/src/asset-import-schema.js'
import type { Tx, DB } from '../../db/src/index.js'
import type { Plan } from '../../db/src/batch-schema.js'
import type {
  AssetSource,
  AssetSourceInput,
  AssetTransferOptions,
  AssetTransferQuery,
} from '../../contracts/src/asset-imports.js'
import { assetColumns } from '../../contracts/src/asset-transfer-options.js'
import type { AssetSchema } from '../../contracts/src/assets.js'
import type { Context } from './context.js'
import { Problem, checkVersion } from './errors.js'
import { audit } from './audit.js'
import { hasFeature, requireFeature } from './features.js'
import { paging } from './members.js'
import { organizationPermissions, requireOrganizationAction } from './organization-policy.js'
import { requireProject } from './permissions.js'
import { requireAssetSchema, lockAssetAccess } from './asset-access.js'

export function exportColumns(schema: AssetSchema) {
  return [
    ...new Set<string>([
      ...assetColumns,
      ...schema.types.flatMap((type) => type.attributes.map((field) => 'attr.' + field.key)),
    ]),
  ]
}
export async function transferOptions(tx: Tx, actor: Context, id: string): Promise<AssetTransferOptions> {
  const schema = await requireAssetSchema(tx, actor, id)
  const { permissions } = await organizationPermissions(tx, actor)
  const project = await requireProject(tx, actor, schema.project_id)
  const can_import = schema.can_write && permissions.includes('bulk.use')
  const can_export = project.permissions.includes('data.export')
  return {
    can_import,
    can_export,
    can_token: can_import && (await hasFeature(tx, actor, 'INTEGRATIONS')),
    columns: can_export ? exportColumns(schema) : [],
  }
}
export async function requireTransfer(tx: Tx, actor: Context, schemaId: string) {
  await lockAssetAccess(tx, actor)
  await requireOrganizationAction(tx, actor, 'bulk.use')
  return requireAssetSchema(tx, actor, schemaId, 'write')
}

type Origin = Selectable<DB['asset_import_sources']>
function describe({ id, schema_id, name, active, version }: Origin): AssetSource {
  return { id, schema_id, name, active, version: Number(version) }
}
export async function createAssetSource(tx: Tx, actor: Context, body: AssetSourceInput) {
  await requireTransfer(tx, actor, body.schema_id)
  const row = await tx
    .insertInto('asset_import_sources')
    .values({ ...body, tenant_id: actor.tenant_id, owner_id: actor.user_id })
    .onConflict((c) => c.doNothing())
    .returningAll()
    .executeTakeFirst()
  if (!row) throw new Problem('CONFLICT')
  await audit(tx, actor, {
    target_type: 'asset_source',
    target_id: row.id,
    action: 'asset.source_created',
    changes: { schema_id: row.schema_id },
  })
  return describe(row)
}
export async function listAssetSources(tx: Tx, actor: Context, secret: string, query: AssetTransferQuery) {
  await requireTransfer(tx, actor, query.schema_id)
  const page = paging(actor, secret, 'assets/sources/' + query.schema_id, query),
    after = page.position<string>()
  const rows = await tx
    .selectFrom('asset_import_sources')
    .selectAll()
    .where('owner_id', '=', actor.user_id)
    .where('schema_id', '=', query.schema_id)
    .$if(!!after, (q) => q.where('id', '>', after!))
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(describe), (row) => row.id)
}
async function own(tx: Tx, actor: Context, id: string, mode: 'none' | 'share' | 'update') {
  const q = tx
    .selectFrom('asset_import_sources')
    .selectAll()
    .where('owner_id', '=', actor.user_id)
    .where('id', '=', id)
  const row = await (mode === 'none' ? q : mode === 'share' ? q.forShare() : q.forUpdate()).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return row
}
const updated = { version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` }
export async function toggleAssetSource(
  tx: Tx,
  actor: Context,
  id: string,
  active: boolean,
  version?: number,
) {
  const before = await own(tx, actor, id, 'update')
  await requireTransfer(tx, actor, before.schema_id)
  checkVersion(before.version, version)
  if (before.active === active) return describe(before)
  const changed = await tx
    .updateTable('asset_import_sources')
    .set({ ...updated, active })
    .where('id', '=', before.id)
    .returningAll()
    .executeTakeFirstOrThrow()
  const tokens = active
    ? []
    : await tx
        .updateTable('personal_tokens')
        .set({ ...updated, revoked_at: updated.updated_at })
        .where('asset_source_id', '=', before.id)
        .where('revoked_at', 'is', null)
        .returning('id')
        .execute()
  await audit(tx, actor, {
    target_type: 'asset_source',
    target_id: id,
    action: 'asset.source_updated',
    changes: { active, revoked: tokens.length },
  })
  return describe(changed)
}
export async function authorizeAssetToken(tx: Tx, actor: Context, id: string) {
  const source = await own(tx, actor, id, 'share')
  await requireTransfer(tx, actor, source.schema_id)
  if (!source.active) throw new Problem('FORBIDDEN')
}

export async function checkAssetSource(
  tx: Tx,
  actor: Context,
  id: string,
  schemaId: string,
  tokenId?: string,
  lock = false,
) {
  const source = await own(tx, actor, id, lock ? 'share' : 'none')
  if (!source.active || source.schema_id !== schemaId.toLowerCase()) throw new Problem('FORBIDDEN')
  if (tokenId) {
    await requireFeature(tx, actor, 'INTEGRATIONS')
    const key = await tx
      .selectFrom('personal_tokens')
      .select('id')
      .where('id', '=', tokenId)
      .where('user_id', '=', actor.user_id)
      .where('asset_source_id', '=', source.id)
      .where('revoked_at', 'is', null)
      .where('expires_at', '>', sql<Date>`clock_timestamp()`)
      .where(sql<boolean>`scopes=array['assets']::text[]`)
      .forShare()
      .executeTakeFirst()
    if (!key) throw new Problem('FORBIDDEN')
  }
  return source
}

// Called by both the generic W5 confirmation route and each independent
// worker transaction. Replaying a captured approval cannot bypass revocation.
export async function checkAssetPlan(tx: Tx, actor: Context, plan: Plan) {
  const params = plan.parameters
  const schema = await requireTransfer(tx, actor, String(params.schema_id))
  if (
    plan.actor_id !== actor.user_id ||
    schema.version !== params.schema_version ||
    plan.access_revision !== actor.access_revision
  )
    throw new Problem('CONFLICT')
  if (plan.operation === 'IMPORT') {
    const source = await checkAssetSource(
      tx,
      actor,
      String(params.source_id),
      schema.id,
      typeof params.token_id === 'string' ? params.token_id : undefined,
      true,
    )
    if (Number(source.version) !== params.source_version) throw new Problem('CONFLICT')
  }
  return schema
}
