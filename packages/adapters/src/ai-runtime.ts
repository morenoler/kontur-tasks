import { createHash } from 'node:crypto'
import type { AiRuntime } from '../../domain/src/ai-settings.js'
import type { Config } from './config.js'

export type AiConfig = Pick<Config, 'sandbox' | 'AI_OLLAMA_URL' | 'AI_OLLAMA_MODELS' | 'AI_OLLAMA_TOKEN'>

// Binding the approved deployment prevents a host change from silently
// redirecting a tenant's data. Rotating the transport key remains independent.
export function aiRuntime(config: AiConfig): AiRuntime {
  if (config.sandbox || !config.AI_OLLAMA_URL || !config.AI_OLLAMA_MODELS)
    return { models: [], deployment: null }
  return {
    models: config.AI_OLLAMA_MODELS.split(',').map((value) => ({
      provider: 'OLLAMA' as const,
      model: value.trim(),
    })),
    deployment: createHash('sha256')
      .update('ollama/v1:' + config.AI_OLLAMA_URL)
      .digest('hex'),
  }
}
