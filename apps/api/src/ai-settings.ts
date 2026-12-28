import { aiRuntime } from '../../../packages/adapters/src/ai-runtime.js'
import type { AiSettingsInput } from '../../../packages/contracts/src/ai-settings.js'
import { readAiSettings, updateAiSettings, aiOptions } from '../../../packages/domain/src/ai-settings.js'
import type { Routes } from './http.js'

export function registerAiSettings(routes: Routes) {
  const runtime = aiRuntime(routes.services.config)
  routes.tenant('aiAdmin.settings', ({ tx, actor }) => readAiSettings(tx, actor, runtime))
  routes.tenant('aiAdmin.update', ({ tx, actor, body, version }) =>
    updateAiSettings(tx, actor, runtime, body as AiSettingsInput, version),
  )
  routes.tenant('ai.options', ({ tx, actor }) => aiOptions(tx, actor, runtime))
}
