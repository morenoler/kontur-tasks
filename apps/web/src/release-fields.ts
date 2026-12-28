import type { Release } from '../../../packages/contracts/src/releases.js'

export const releaseFields = ['name', 'description', 'start_date', 'target_date'] as const
export type ReleaseField = (typeof releaseFields)[number]
export type ReleaseDraft = Record<ReleaseField, string>

export function releaseDraft(value?: Release): ReleaseDraft {
  return {
    name: value?.name ?? '',
    description: value?.description ?? '',
    start_date: value?.start_date ?? '',
    target_date: value?.target_date ?? '',
  }
}

export function releaseBody(draft: ReleaseDraft, base?: Release) {
  const changes = {
    name: draft.name.trim().normalize('NFC'),
    description: draft.description,
    start_date: draft.start_date || null,
    target_date: draft.target_date || null,
  }
  return Object.fromEntries(
    releaseFields.filter((key) => !base || base[key] !== changes[key]).map((key) => [key, changes[key]]),
  )
}

export function compareRelease(base: Release, values: ReleaseDraft, latest: Release) {
  const before = releaseDraft(base),
    remote = releaseDraft(latest)
  const mine = { ...values, name: values.name.trim().normalize('NFC') }
  const incoming = releaseFields.filter((field) => before[field] !== remote[field])
  const conflicts = incoming.filter((field) => mine[field] !== before[field] && mine[field] !== remote[field])
  const combined = { ...mine }
  for (const field of incoming) if (!conflicts.includes(field)) combined[field] = remote[field]
  return { before, mine, remote, combined, incoming, conflicts }
}
