import type {
  AssetSchemaInput,
  AssetSchemaQuery,
  AssetSearchQuery,
  AssetInput,
  AssetPatch,
  AssetQuery,
  AssetPageQuery,
  AssetLinkQuery,
  AssetLinkInput,
  AssetLoanInput,
  AssetReturnInput,
} from '../../../packages/contracts/src/assets.js'
import {
  requireAsset,
  requireAssetProject,
  requireAssetSchema,
  getAssetSchema,
  listAssetSchemas,
  assetUsers,
} from '../../../packages/domain/src/asset-access.js'
import { saveAssetSchema } from '../../../packages/domain/src/asset-schema.js'
import { assetHistory, assetIssues } from '../../../packages/domain/src/asset-read.js'
import { listAssets, getAsset, saveAsset } from '../../../packages/domain/src/assets.js'
import { linkAssets, unlinkAssets, listAssetLinks } from '../../../packages/domain/src/asset-links.js'
import {
  issueAssets,
  editIssueAssets,
  authorizeAssetField,
} from '../../../packages/domain/src/asset-issues.js'
import {
  authorizeLoan,
  issueLoan,
  returnLoan,
  listAssetRequests,
  personalAssetLoans,
} from '../../../packages/domain/src/asset-loans.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import type { Routes, TenantContext } from './http.js'

const writer = ({ tx, actor, params }: TenantContext) => requireAsset(tx, actor, params.id!, 'write')
const loan = ({ tx, actor, params, body }: TenantContext) =>
  authorizeLoan(tx, actor, params.id!, body as AssetLoanInput | AssetReturnInput)
const attached = (ctx: TenantContext) => ctx.params.asset_id ?? (ctx.body as { asset_id: string }).asset_id
const field = (ctx: TenantContext) => authorizeAssetField(ctx.tx, ctx.actor, ctx.params.id!, attached(ctx))
export function registerAssets(routes: Routes) {
  routes.tenant('asset.schemas', ({ tx, actor, secret, query }) =>
    listAssetSchemas(tx, actor, secret, query as AssetSchemaQuery),
  )
  routes.tenant('asset.schema', ({ tx, actor, params }) => getAssetSchema(tx, actor, params.id!))
  routes.tenant(
    'asset.createSchema',
    ({ tx, actor, body }) => saveAssetSchema(tx, actor, body as AssetSchemaInput),
    ({ tx, actor, body }) => requireAssetProject(tx, actor, (body as AssetSchemaInput).project_id, 'manage'),
  )
  routes.tenant(
    'asset.updateSchema',
    ({ tx, actor, body, params, version }) =>
      saveAssetSchema(tx, actor, body as AssetSchemaInput, params.id!, version),
    ({ tx, actor, params }) => requireAssetSchema(tx, actor, params.id!, 'manage'),
  )
  routes.tenant('asset.users', ({ tx, actor, secret, query, params }) =>
    assetUsers(tx, actor, secret, params.id!, query as AssetSearchQuery),
  )
  routes.tenant('asset.list', ({ tx, actor, secret, query }) =>
    listAssets(tx, actor, secret, query as AssetQuery),
  )
  routes.tenant('asset.get', ({ tx, actor, secret, params }) => getAsset(tx, actor, params.id!, secret))
  routes.tenant(
    'asset.create',
    ({ tx, actor, body, secret }) => saveAsset(tx, actor, body as AssetInput, undefined, undefined, secret),
    async ({ tx, actor, body }) => {
      const type = await tx
        .selectFrom('asset_types')
        .select('schema_id')
        .where('id', '=', (body as AssetInput).type_id)
        .executeTakeFirst()
      if (!type) throw new Problem('NOT_FOUND')
      await requireAssetSchema(tx, actor, type.schema_id, 'write')
    },
  )
  routes.tenant(
    'asset.update',
    ({ tx, actor, secret, params, body, version }) =>
      saveAsset(tx, actor, body as AssetPatch, params.id!, version, secret),
    writer,
  )
  routes.tenant('asset.history', ({ tx, actor, secret, params, query }) =>
    assetHistory(tx, actor, secret, params.id!, query as AssetPageQuery),
  )
  routes.tenant('asset.issues', ({ tx, actor, secret, params, query }) =>
    assetIssues(tx, actor, secret, params.id!, query as AssetPageQuery),
  )
  routes.tenant('asset.links', ({ tx, actor, secret, params, query }) =>
    listAssetLinks(tx, actor, secret, params.id!, query as AssetLinkQuery),
  )
  routes.tenant(
    'asset.link',
    ({ tx, actor, secret, params, body, version }) =>
      linkAssets(tx, actor, params.id!, body as AssetLinkInput, version, secret),
    writer,
  )
  routes.tenant(
    'asset.unlink',
    ({ tx, actor, params, version }) => unlinkAssets(tx, actor, params.id!, params.link_id!, version),
    writer,
  )
  routes.tenant('asset.forIssue', ({ tx, actor, secret, params, query }) =>
    issueAssets(tx, actor, secret, params.id!, query as AssetPageQuery),
  )
  routes.tenant(
    'asset.attach',
    (ctx) => editIssueAssets(ctx.tx, ctx.actor, ctx.secret, ctx.params.id!, attached(ctx), true, ctx.version),
    field,
  )
  routes.tenant(
    'asset.detach',
    (ctx) =>
      editIssueAssets(ctx.tx, ctx.actor, ctx.secret, ctx.params.id!, attached(ctx), false, ctx.version),
    field,
  )
  routes.tenant('asset.requests', ({ tx, actor, secret, params, query }) =>
    listAssetRequests(tx, actor, secret, params.id!, query as AssetSearchQuery),
  )
  routes.tenant(
    'asset.loan',
    ({ tx, actor, secret, params, body, version }) =>
      issueLoan(tx, actor, params.id!, body as AssetLoanInput, version, secret),
    loan,
  )
  routes.tenant(
    'asset.return',
    ({ tx, actor, secret, params, body, version }) =>
      returnLoan(tx, actor, params.id!, body as AssetReturnInput, version, secret),
    loan,
  )
  routes.tenant('asset.portalLoans', ({ tx, actor, secret, params, query }) =>
    personalAssetLoans(tx, actor, secret, params.slug!, params.id!, query as AssetPageQuery),
  )
}
