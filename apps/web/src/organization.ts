import type { Member, TenantRole } from '../../../packages/contracts/src/types.js'
import { failure } from './identity.js'

export const roles: readonly TenantRole[] = ['owner', 'admin', 'member', 'guest', 'customer']

export const canManageTeam = (role: TenantRole) => role === 'owner' || role === 'admin'
export const canReadTeam = (role: TenantRole) => canManageTeam(role) || role === 'member'

export function canChangeMember(actor: TenantRole, subject: TenantRole) {
  return actor === 'owner' || (actor === 'admin' && subject !== 'owner')
}

export function assignableRoles(actor: TenantRole) {
  if (!canManageTeam(actor)) return []
  return roles.filter((role) => canChangeMember(actor, role))
}

type MemberFields = Pick<Member, 'role' | 'state'>

export function changedMember(before: MemberFields, after: MemberFields): Partial<MemberFields> {
  const patch: Partial<MemberFields> = {}
  if (before.role !== after.role) patch.role = after.role
  if (before.state !== after.state) patch.state = after.state
  return patch
}

export function initials(name: string) {
  const words = name.trim().split(/\s+/)
  return [words[0], words.length > 1 ? words.at(-1) : '']
    .map((word) => Array.from(word ?? '')[0]).join('').toLocaleUpperCase()
}

export function toneIndex(text: string, count = 6) {
  let index = 0
  for (const char of text) index = (index * 31 + (char.codePointAt(0) ?? 0)) % count
  return index
}

export function canLeaveOrganization(name: string, confirmation: string) {
  return name.length > 0 && confirmation === name
}

export function knownTimezone(value: string) {
  if (!value || value.startsWith('+') || value.startsWith('-')) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch {
    return false
  }
}

export function errorKey(raw: unknown) {
  const { status, code } = failure(raw)
  if (code === 'QUOTA_EXCEEDED') return 'quota'
  if (code === 'FEATURE_DISABLED') return 'feature'
  if (code === 'STALE_VERSION' || status === 412) return 'stale'
  if (code === 'LAST_OWNER' || code === 'LAST_ACTIVE_OWNER') return 'lastOwner'
  if (code === 'CURSOR_INVALID') return 'cursor'
  if (code === 'IN_PROGRESS') return 'busy'
  if (code === 'MEMBER_EXISTS' || code === 'ALREADY_MEMBER') return 'already'
  if (status === 404 || code === 'NOT_FOUND') return 'missing'
  if (status === 403 || code === 'FORBIDDEN') return 'denied'
  if (status === 409) return 'conflict'
  if (status === 429) return 'rate'
  if (status === 422 || status === 400) return 'invalid'
  return 'offline'
}
