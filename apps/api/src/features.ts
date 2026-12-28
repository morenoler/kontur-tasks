import type { ProfileInput } from '../../../packages/contracts/src/features.js'
import { getFeatures, profileSettings, updateFeatures } from '../../../packages/domain/src/features.js'
import type { Routes } from './http.js'

export function registerFeatures(routes: Routes) {
  routes.tenant('feature.list', ({ tx, actor }) => getFeatures(tx, actor))
  routes.tenant('feature.get', ({ tx, actor }) => profileSettings(tx, actor))
  routes.tenant('feature.update', ({ tx, actor, body, version }) =>
    updateFeatures(tx, actor, body as ProfileInput, version),
  )
}
