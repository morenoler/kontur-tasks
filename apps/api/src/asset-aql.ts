import type { Routes } from './http.js'
import type { AssetAqlQuery } from '../../../packages/contracts/src/asset-aql.js'
import { searchAssets } from '../../../packages/domain/src/asset-aql.js'
export function registerAssetAql(routes: Routes) {
  routes.tenant('asset.search', ({ tx, actor, secret, body }) =>
    searchAssets(tx, actor, secret, body as AssetAqlQuery),
  )
}
