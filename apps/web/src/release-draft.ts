import type { ReleaseRef } from '../../../packages/contracts/src/releases.js'

export const roles = ['affects', 'fix'] as const
type Role = (typeof roles)[number]
type Links = Record<Role, ReleaseRef[]>
interface Change {
  role: Role
  release: ReleaseRef
  add: boolean
}

export function canChangeLink(release: ReleaseRef, role: Role, applied: boolean) {
  return !release.archived_at && (release.state === 'PLANNED' || (role === 'affects' && !applied))
}

export function changedLinks(before: Links, after: Links) {
  const changes: Change[] = []
  for (const role of roles) {
    const was = new Set(before[role].map((r) => r.id))
    const now = new Set(after[role].map((r) => r.id))
    for (const release of before[role]) if (!now.has(release.id)) changes.push({ role, release, add: false })
    for (const release of after[role]) if (!was.has(release.id)) changes.push({ role, release, add: true })
  }
  return changes
}

// Apply only the user's toggles to fresh memberships. If both editors made
// the same change it is already present. Neither role implies the other.
export function applyLinks(current: Links, changes: Change[]) {
  const result: Links = { fix: [], affects: [] }
  for (const role of roles) {
    const selected = new Map(current[role].map((r) => [r.id, r]))
    for (const change of changes) {
      if (change.role !== role) continue
      if (!change.add) selected.delete(change.release.id)
      else if (!selected.has(change.release.id)) selected.set(change.release.id, change.release)
    }
    result[role] = [...selected.values()]
  }
  return result
}

export function reviewLinks(current: Links, draft: Links, available: ReleaseRef[]) {
  const known = new Map([...current.affects, ...current.fix, ...available].map((r) => [r.id, r]))
  const changes = changedLinks(current, draft)
  const blocked = changes.filter(({ role, release, add }) => {
    const item = known.get(release.id)
    return !item || !canChangeLink(item, role, !add)
  })
  const allowed = changes.filter((change) => !blocked.includes(change))
  return { known, changes, blocked, allowed }
}
