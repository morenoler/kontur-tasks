import {
  presets,
  sandboxBlocked,
  type FeatureProfile,
  type ProfileInput,
} from '../../../packages/contracts/src/features.js'
import { getFeatures, profileSettings, updateFeatures } from '../../../packages/domain/src/features.js'
import type { Routes } from './http.js'

export function registerFeatures(routes: Routes) {
  const { sandbox } = routes.services.config
  const visible = <T extends FeatureProfile>(profile: T) =>
    sandbox
      ? { ...profile, sandbox: true, modules: profile.modules.filter((m) => !sandboxBlocked.has(m)) }
      : profile
  routes.tenant('feature.list', async ({ tx, actor }) => visible(await getFeatures(tx, actor)))
  routes.tenant('feature.get', async ({ tx, actor }) => visible(await profileSettings(tx, actor)))
  routes.tenant('feature.update', async ({ tx, actor, body, version }) => {
    const data = body as ProfileInput
    const modules = data.modules ?? (data.profile === 'CUSTOM' ? [] : presets[data.profile].modules)
    return visible(
      await updateFeatures(
        tx,
        actor,
        sandbox ? { ...data, modules: modules.filter((m) => !sandboxBlocked.has(m)) } : data,
        version,
      ),
    )
  })
}
