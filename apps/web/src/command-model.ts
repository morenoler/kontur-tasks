import type { Project, TenantRole } from '../../../packages/contracts/src/types.js'
import { canManageTeam, canReadTeam } from './organization.js'
import { hasProjectPermission } from './projects.js'

export const commandsText = {
  palette: ['Палитра команд', 'Command palette'],
  help: ['Горячие клавиши', 'Keyboard shortcuts'],
  find: ['Найти команду или проект', 'Find a command or project'],
  finding: ['Ищем проекты…', 'Finding projects…'],
  none: ['Команды не найдены', 'No commands found'],
  choose: ['Выбрать', 'Select'],
  run: ['Выполнить', 'Run'],
  dismiss: ['Закрыть окно', 'Dismiss dialog'],
  use: ['Сочетания клавиш не действуют во время ввода текста.', 'Shortcuts are inactive while typing.'],
} as const

export type Section = 'members' | 'groups' | 'catalogs' | 'audit' | 'jobs'
export function sectionAllowed(section: Section, role: TenantRole) {
  return section === 'members' || section === 'jobs' ? canReadTeam(role) : canManageTeam(role)
}

export function commandMatch(value: string, query: string) {
  const searchable = value.toLocaleLowerCase()
  return query.trim().toLocaleLowerCase().split(/\s+/u).every(word => searchable.includes(word))
}

// For "Board SHOP" and "SHOP Board", search the project catalog for the
// identifying part only. The complete input still filters individual actions.
export function projectTerm(query: string, labels: string[]) {
  const full = query.trim().replace(/\s+/gu, ' ').toLocaleLowerCase()
  for (const label of labels) {
    const text = label.toLocaleLowerCase()
    if (full === text) return ''
    if (full.startsWith(text + ' ')) return full.slice(text.length + 1)
    if (full.endsWith(' ' + text)) return full.slice(0, -text.length - 1)
  }
  return full
}

export function commandTarget<T extends Pick<Project, 'key' | 'permissions' | 'archived_at'>>(projects: T[], preferred?: string) {
  const available = projects.filter(project => hasProjectPermission(project, 'issue.create'))
  return available.find(project => project.key === preferred?.toUpperCase()) ?? available[0]
}

export function commandKey(event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing'>) {
  if (event.altKey || event.isComposing) return
  if (event.ctrlKey || event.metaKey) return event.code === 'KeyK' && !event.shiftKey ? 'palette' : undefined
  if (event.key === '?') return 'help'
  if (event.key === '/') return 'search'
}
