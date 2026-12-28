import type { TestContext } from 'node:test'
import type { AiPolicy, AiSettings } from '../../packages/contracts/src/ai-settings.js'
import { seedProjects, smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { apiFixture } from './api.js'
import { call, put } from './service-wire.js'

export const aiPath = '/organization/ai'
export const policy: AiPolicy = {
  provider: 'OLLAMA',
  model: 'local-model:v1',
  project_ids: [p.north],
  field_types: [
    'SUMMARY',
    'DESCRIPTION',
    'SHARED_COMMENTS',
    'STATUS',
    'HISTORY',
    'POINTS',
    'DUE_DATE',
    'METRICS',
    'KNOWLEDGE',
  ],
  allowed_actions: ['CREATE', 'UPDATE', 'LINK', 'COMMENT'],
  max_actions: 5,
  daily_requests: 20,
  max_output_tokens: 4096,
  retention_hours: 24,
  allow_restricted: false,
  monthly_dialogs: 10,
  pricing: { currency: 'RUB', input_per_million: 2500, output_per_million: 12000 },
}
export async function aiFixture(t: TestContext, origin = 'http://127.0.0.1:11434') {
  const f = await apiFixture(t, {
    ai: {
      AI_OLLAMA_URL: origin,
      AI_OLLAMA_MODELS: policy.model + ', second',
      AI_OLLAMA_TOKEN: 'test-credential',
    },
  })
  await seedProjects(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test')
  const enable = (changes: Partial<AiPolicy> = {}, version = 1) =>
    call<AiSettings>(anna, aiPath, put({ enabled: true, policy: { ...policy, ...changes } }, version))
  const disable = (version = 2) => call<AiSettings>(anna, aiPath, put({ enabled: false }, version))
  return { ...f, anna, ivan, enable, disable }
}
