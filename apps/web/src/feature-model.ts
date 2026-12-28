import type { ProfileSettings, ProfileInput } from '../../../packages/contracts/src/features.js'
import {
  operationFeature,
  sandboxBlocked,
  resources,
  type Resource,
  type Feature,
} from '../../../packages/contracts/src/feature-options.js'

export type ProfileChoice = Pick<ProfileSettings, 'profile' | 'limits' | 'modules' | 'sandbox'>
export type ProfileForm = Pick<ProfileSettings, 'profile' | 'modules'> & { limits: Record<Resource, string> }
export function accessFor(modules: readonly Feature[]) {
  const enabled = new Set(modules)
  return (op: string) => {
    const feature = operationFeature(op)
    return !feature || enabled.has(feature)
  }
}
export function disabledBy(before: Feature[], after: Feature[]) {
  return before.filter((feature) => !after.includes(feature))
}
export function profileForm(value: ProfileChoice): ProfileForm {
  return {
    profile: value.profile,
    modules: value.modules.filter((module) => !value.sandbox || !sandboxBlocked.has(module)),
    limits: Object.fromEntries(
      resources.map((resource) => [resource, String(value.limits[resource] ?? '')]),
    ) as Record<Resource, string>,
  }
}
export function limitInput(raw: string): number | null | undefined {
  const value = raw.trim()
  if (!value) return null
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return undefined
  return Number(value)
}
export function profileBody(form: ProfileForm): ProfileInput | undefined {
  const { profile, modules } = form
  if (profile !== 'CUSTOM') return { profile }
  const limits = {} as ProfileSettings['limits']
  for (const key of resources) {
    const number = limitInput(form.limits[key])
    if (number === undefined) return undefined
    limits[key] = number
  }
  return { profile, modules, limits }
}
export function usagePercent(value: number, limit: number | null) {
  if (limit === null) return null
  if (!limit) return value > 0 ? 100 : 0
  return Math.max(0, Math.min(100, (100 * value) / limit))
}
