import { z } from 'zod'
import { errorCase, tenant, version, type Operation } from './base.js'

import { moduleCodes, presets, resources } from './feature-options.js'
export * from './feature-options.js'
const moduleList = z
  .array(z.enum(moduleCodes))
  .max(moduleCodes.length)
  .refine((m) => new Set(m).size === m.length)
const profile = z.enum(['CORE', 'TEAM', 'SCALE', 'CUSTOM'])
const quantity = z.int().nonnegative()
const amounts = z.record(z.enum(resources), quantity)
const limits = z.record(z.enum(resources), quantity.nullable())
export const profileInput = z
  .strictObject({ profile, modules: moduleList.optional(), limits: limits.optional() })
  .refine((v) => v.profile !== 'CUSTOM' || (v.modules !== undefined && v.limits !== undefined))
const features = z.strictObject({
  profile,
  modules: moduleList,
  version,
  sandbox: z.literal(true).optional(),
})
const settings = features.extend({ limits, usage: amounts })
export type FeatureProfile = z.infer<typeof features>
export type ProfileSettings = z.infer<typeof settings>
export type ProfileInput = z.infer<typeof profileInput>
const usage = { ACTIVE_USERS: 1, STORAGE_BYTES: 0, JOBS: 0, AI_REQUESTS: 0 }
const admin = tenant + '/organization/features'
export const featureOperations: Operation[] = [
  {
    id: 'feature.list',
    method: 'GET',
    path: tenant + '/features',
    scope: 'organization',
    summary: 'Доступные модули организации',
    response: features,
    examples: [
      { result: { profile: 'SCALE', version: 1, modules: presets.SCALE.modules } },
      { result: { profile: 'CORE', version: 2, modules: presets.CORE.modules } },
    ],
  },
  {
    id: 'feature.get',
    method: 'GET',
    path: admin,
    scope: 'administrator',
    summary: 'Профиль, ограничения и текущее потребление',
    response: settings,
    examples: [
      { result: { profile: 'TEAM', version: 1, ...presets.TEAM, usage } },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  {
    id: 'feature.update',
    method: 'PUT',
    path: admin,
    scope: 'administrator',
    match: true,
    summary: 'Применить профиль и лимиты организации',
    request: profileInput,
    response: settings,
    examples: [
      { body: { profile: 'CORE' }, result: { profile: 'CORE', version: 2, ...presets.CORE, usage } },
      { body: { profile: 'TEAM' }, ...errorCase(412, 'STALE_VERSION') },
    ],
  },
]
