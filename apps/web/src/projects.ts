import { calendarDay } from './display-format.js'
import type { Member, Project, ProjectRole, ProjectUser } from '../../../packages/contracts/src/types.js'

export { projectKinds } from '../../../packages/contracts/src/templates.js'
export const internalRoles = ['project_admin', 'member', 'viewer'] as const

export function memberRoles(member: Pick<Member, 'role'> | Pick<ProjectUser, 'role'>, service = false): readonly ProjectRole[] {
  return member.role === 'guest' ? ['guest'] : member.role === 'customer' ? [] : service ? [...internalRoles, 'agent'] : internalRoles
}

export function asProjectMember(member: Member): ProjectUser {
  return {
    id: member.user_id, name: member.name, role: member.role === 'guest' ? 'guest' : 'member',
    assignable: member.role !== 'guest',
  }
}

export function validProjectKey(value: string) {
  return /^[A-Z][A-Z0-9]{1,9}$/.test(value)
}

export function validProjectName(value: string) {
  const size = Array.from(value.trim()).length
  return size > 0 && size <= 120
}

export function hasProjectPermission(project: Pick<Project, 'permissions' | 'archived_at'> | undefined, operation: string) {
  return Boolean(project && !project.archived_at && project.permissions.includes(operation))
}

export type RoleDifference = {
  id: string
  name: string
  from: ProjectRole | null
  to: ProjectRole | null
}

export function memberDifferences(before: ProjectUser[], after: ProjectUser[]) {
  const changed: RoleDifference[] = []
  const prior = new Map(before.map((person) => [person.id, person]))
  const next = new Map(after.map((person) => [person.id, person]))
  for (const [id, person] of prior) {
    const target = next.get(id)
    if (target?.role !== person.role) {
      changed.push({ id, name: person.name, from: person.role, to: target?.role ?? null })
    }
  }
  for (const [id, person] of next) {
    if (!prior.has(id)) changed.push({ id, name: person.name, from: null, to: person.role })
  }
  return changed
}

export function latestWithDraft(before: ProjectUser[], draft: ProjectUser[], latest: ProjectUser[]) {
  const changes = memberDifferences(before, draft)
  const members = new Map(latest.map((person) => [person.id, person]))
  for (const { id, to } of changes) {
    if (!to) {
      members.delete(id)
      continue
    }
    const person = members.get(id) ?? draft.find((item) => item.id === id)
    if (person) members.set(id, { ...person, role: to })
  }
  return Array.from(members.values())
}

export function membershipBody(members: ProjectUser[], preview = false) {
  return {
    members: members.map((person) => ({ user_id: person.id, role: person.role })),
    ...(preview ? { preview } : {}),
  }
}

export function projectRoute(project: Pick<Project, 'key' | 'board_id' | 'start_view'>, view: string = project.start_view ?? 'summary') {
  const path = '/p/' + encodeURIComponent(project.key) + '/' + view
  return view === 'board' || view === 'backlog' ? path + '?board_id=' + encodeURIComponent(project.board_id) : path
}

// Board and backlog share the same filters. A sprint cannot be combined with
// a backlog, and grouping by release is only valid in the backlog.
export function boardRoute(
  project: Pick<Project, 'key' | 'board_id'>,
  params: URLSearchParams,
  view: 'board' | 'backlog',
  sprint?: string,
) {
  const next = new URLSearchParams(params)
  next.set('board_id', next.get('board_id') ?? project.board_id)
  next.delete('view')
  next.delete('sprint_id')
  if (view === 'board') {
    if (sprint) next.set('sprint_id', sprint)
    if (next.get('group_by') === 'VERSION') next.delete('group_by')
  }
  return '/p/' + encodeURIComponent(project.key) + '/' + view + '?' + next.toString()
}

export function formatDate(value: string, locale: string, zona: string, time = false) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return calendarDay(value, locale)
  const moment = new Date(value)
  if (Number.isNaN(moment.valueOf())) return '—'
  return new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: zona,
    ...(time ? { hour: '2-digit', minute: '2-digit' } : {}),
  }).format(moment)
}
