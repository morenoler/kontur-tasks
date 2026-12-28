import type {
  AssetSourceInput,
  AssetTransferQuery,
  AssetImport,
  AssetBulk,
  AssetExport,
} from '../../../packages/contracts/src/asset-imports.js'
import type { PageQuery } from '../../../packages/contracts/src/access.js'
import {
  previewAssetImport,
  previewAssetBulk,
  listAssetPlans,
  getAssetPlan,
} from '../../../packages/domain/src/asset-imports.js'
import {
  transferOptions,
  createAssetSource,
  listAssetSources,
  toggleAssetSource,
  checkAssetSource,
  requireTransfer,
} from '../../../packages/domain/src/asset-sources.js'
import { authorizeAssetExport, createAssetExport } from '../../../packages/domain/src/asset-export.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { requireSession, type Routes, type TenantContext } from './http.js'

function sender(ctx: TenantContext) {
  if (!ctx.req.headers.authorization) throw new Problem('FORBIDDEN')
  return requireSession(ctx).session_id
}

export function registerAssetImports(routes: Routes) {
  const writable = ({ tx, actor, body }: TenantContext) =>
    requireTransfer(tx, actor, (body as { schema_id: string }).schema_id)
  const authorize = (provider: boolean) => async (ctx: TenantContext) => {
    const input = ctx.body as AssetImport
    const token = provider ? sender(ctx) : undefined
    const schema = await writable(ctx)
    await checkAssetSource(ctx.tx, ctx.actor, input.source_id, schema.id, token)
  }
  routes.tenant('asset.transferOptions', ({ tx, actor, query }) =>
    transferOptions(tx, actor, (query as { schema_id: string }).schema_id),
  )
  routes.tenant('asset.sources', ({ tx, actor, secret, query }) =>
    listAssetSources(tx, actor, secret, query as AssetTransferQuery),
  )
  routes.tenant(
    'asset.sourceCreate',
    ({ tx, actor, body }) => createAssetSource(tx, actor, body as AssetSourceInput),
    writable,
  )
  routes.tenant('asset.sourceUpdate', ({ tx, actor, params, body, version }) =>
    toggleAssetSource(tx, actor, params.id!, (body as { active: boolean }).active, version),
  )
  routes.tenant(
    'asset.import',
    ({ tx, actor, secret, body }) => previewAssetImport(tx, actor, secret, body as AssetImport),
    authorize(false),
  )
  routes.tenant(
    'asset.snapshot',
    (ctx) => previewAssetImport(ctx.tx, ctx.actor, ctx.secret, ctx.body as AssetImport, sender(ctx)),
    authorize(true),
  )
  routes.tenant(
    'asset.bulk',
    ({ tx, actor, secret, body }) => previewAssetBulk(tx, actor, secret, body as AssetBulk),
    writable,
  )
  routes.tenant('asset.transfers', ({ tx, actor, secret, query }) =>
    listAssetPlans(tx, actor, secret, query as AssetTransferQuery),
  )
  routes.tenant('asset.transfer', ({ tx, actor, secret, params, query }) =>
    getAssetPlan(tx, actor, secret, params.id!, query as PageQuery),
  )
  routes.tenant(
    'asset.export',
    ({ tx, actor, body }) => createAssetExport(tx, actor, body as AssetExport),
    ({ tx, actor, body }) => authorizeAssetExport(tx, actor, body as AssetExport),
  )
}
