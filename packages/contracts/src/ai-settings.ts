import { z } from 'zod'
import { tenant, version, id, errorCase, exampleId as uid, type Operation } from './base.js'
import { aiFields, aiCommands } from './ai-options.js'

const distinct = (values: string[]) => new Set(values).size === values.length
export const modelName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._/-]{0,119}$/)
const fields = z.array(z.enum(aiFields)).min(1).max(aiFields.length).refine(distinct)
const actions = z.array(z.enum(aiCommands)).max(aiCommands.length).refine(distinct)
const maxActions = z.int().min(1).max(25)
const price = z.int().min(0).max(100_000_000)
export const costPolicy = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  input_per_million: price,
  output_per_million: price,
})
export const providerPolicy = z.strictObject({
  provider: z.literal('OLLAMA'),
  model: modelName,
  field_types: fields,
  allowed_actions: actions,
  daily_requests: z.int().min(1).max(100_000),
  max_output_tokens: z.int().min(128).max(16384),
  max_actions: maxActions,
  retention_hours: z.int().min(1).max(720),
  allow_restricted: z.boolean(),
  monthly_dialogs: z.int().min(0).max(1_000_000),
  pricing: costPolicy,
})
export const aiPolicy = providerPolicy.extend({
  project_ids: z
    .array(id)
    .min(1)
    .max(500)
    .refine((a) => distinct(a.map((v) => v.toLowerCase()))),
})
const edit = z.discriminatedUnion('enabled', [
  z.strictObject({ enabled: z.literal(true), policy: aiPolicy }),
  z.strictObject({ enabled: z.literal(false) }),
])
const settings = z.strictObject({
  version,
  enabled: z.boolean(),
  available: z.boolean(),
  models: z.array(z.strictObject({ provider: z.literal('OLLAMA'), model: modelName })),
  policy: aiPolicy.nullable(),
})
const project = z.strictObject({
  id,
  key: z.string(),
  name: z.string(),
  commands: actions,
  can_share_restricted: z.boolean(),
})
const options = z.strictObject({
  available: z.boolean(),
  projects: z.array(project),
  field_types: z.array(z.enum(aiFields)),
  allowed_actions: actions,
  max_actions: maxActions.optional(),
  model: modelName.optional(),
})
export type ProviderPolicy = z.infer<typeof providerPolicy>
export type AiPolicy = z.infer<typeof aiPolicy>
export type AiPricing = z.infer<typeof costPolicy>
export type AiSettings = z.infer<typeof settings>
export type AiSettingsInput = z.infer<typeof edit>
export type AiOptions = z.infer<typeof options>
const route = tenant + '/organization/ai'
const disabled = { version: 1, enabled: false, available: false, models: [], policy: null }
const sample: AiPolicy = {
  provider: 'OLLAMA',
  model: 'local-model',
  project_ids: [uid],
  field_types: ['SUMMARY', 'DESCRIPTION'],
  allowed_actions: ['CREATE'],
  daily_requests: 100,
  max_output_tokens: 2048,
  max_actions: 5,
  retention_hours: 24,
  allow_restricted: false,
  monthly_dialogs: 0,
  pricing: { currency: 'RUB', input_per_million: 0, output_per_million: 0 },
}
export const aiSettingOperations: Operation[] = [
  {
    id: 'aiAdmin.settings',
    method: 'GET',
    scope: 'administrator',
    path: route,
    summary: 'Настройки провайдера и список доступных моделей',
    response: settings,
    examples: [{ result: disabled }, errorCase(403, 'FORBIDDEN')],
  },
  {
    id: 'aiAdmin.update',
    method: 'PUT',
    scope: 'administrator',
    path: route,
    match: true,
    summary: 'Включить провайдера с явной политикой или остановить передачу данных',
    request: edit,
    response: settings,
    examples: [
      {
        body: { enabled: true, policy: sample },
        result: {
          version: 2,
          enabled: true,
          available: true,
          models: [{ provider: 'OLLAMA', model: sample.model }],
          policy: sample,
        },
      },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
  {
    id: 'ai.options',
    method: 'GET',
    scope: 'organization',
    path: tenant + '/ai/options',
    summary: 'Доступные проекты, поля и действия помощника',
    response: options,
    examples: [
      { result: { available: false, projects: [], field_types: [], allowed_actions: [] } },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
]
