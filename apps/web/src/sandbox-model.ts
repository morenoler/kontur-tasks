import {
  sandboxPackage,
  type SandboxPackage,
  type SandboxOptions,
  type SandboxInput,
  type SandboxPreview,
} from '../../../packages/contracts/src/sandbox.js'

export const maxPackageBytes = 1024 * 1024
export type Role = SandboxOptions['roles'][number]
export type Replacement = NonNullable<SandboxInput['replacements']>[number]
export type Mapping = {
  statuses: Record<string, string>
  roles: Partial<Record<Role, Role | ''>>
  replacements: Replacement[]
}
export function readPackage(raw: string): SandboxPackage | null {
  try {
    if (new TextEncoder().encode(raw).length > maxPackageBytes) return null
    const parsed = sandboxPackage.safeParse(JSON.parse(raw.replace(/^\ufeff/, '')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
export function autoMap(data: SandboxPackage, options: SandboxOptions): Mapping {
  return {
    statuses: Object.fromEntries(
      data.workflow.states.map(({ code }) => [
        code,
        options.statuses.find((item) => item.code === code)?.id ?? '',
      ]),
    ),
    roles: Object.fromEntries(data.roles.map((role) => [role, options.roles.includes(role) ? role : ''])),
    replacements: [],
  }
}
export function needsResolution(options: SandboxOptions, from: string, to: string) {
  return (
    options.statuses.find((s) => s.id === from)?.category !== 'DONE' &&
    options.statuses.find((s) => s.id === to)?.category === 'DONE'
  )
}
export function targetPlan(
  data: SandboxPackage,
  options: SandboxOptions,
  form: Mapping,
): SandboxInput | null {
  const status_map = data.workflow.states.map(({ code }) => ({ code, status_id: form.statuses[code] ?? '' }))
  const role_map: SandboxInput['role_map'] = []
  for (const from of data.roles) {
    const to = form.roles[from]
    if (!to || !options.roles.includes(to)) return null
    role_map.push({ from, to })
  }
  const used = new Set(status_map.map((m) => m.status_id))
  if (
    used.size !== status_map.length ||
    status_map.some((m) => !options.statuses.some((s) => s.id === m.status_id))
  )
    return null
  if (new Set(role_map.map((m) => m.to)).size !== role_map.length) return null
  const replacements = form.replacements
  for (const move of replacements) {
    if (
      used.has(move.from_status_id) ||
      !used.has(move.to_status_id) ||
      !options.active_status_ids.includes(move.from_status_id)
    )
      return null
    if (
      needsResolution(options, move.from_status_id, move.to_status_id)
        ? !options.resolutions.some((r) => r.id === move.resolution_id)
        : !!move.resolution_id
    )
      return null
  }
  return { project_id: options.project_id, package: data, status_map, role_map, replacements }
}
export function canPublish(
  preview: Pick<SandboxPreview, 'valid' | 'missing' | 'errors' | 'expires_at'>,
  accepted: boolean,
  now: number,
) {
  return (
    accepted &&
    preview.valid &&
    !preview.errors.length &&
    !preview.missing.length &&
    Date.parse(preview.expires_at) > now
  )
}
