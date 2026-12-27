import type { Issue, Status, Transition } from '../../../packages/contracts/src/types.js'
import type { BoardColumn } from './read-models.js'

type ColumnTarget = { id: string; statuses: Pick<Status, 'id'>[] }
export type BoardFilter = { text: string; assignee: string; priority: string }

export function allowedTargets(
  source: string,
  columns: ColumnTarget[],
  available: Pick<Transition, 'to_status'>[],
) {
  const availableIds = new Set(available.map((item) => item.to_status.id))
  return new Set(columns.filter((column) => column.id !== source &&
    column.statuses.some((status) => availableIds.has(status.id))).map((column) => column.id))
}

export function matchesCard(
  issue: Pick<Issue, 'key' | 'summary' | 'assignee_id' | 'priority'>,
  filter: BoardFilter,
) {
  if (filter.assignee === 'empty' ? !!issue.assignee_id : filter.assignee && filter.assignee !== issue.assignee_id) return false
  if (filter.priority && filter.priority !== issue.priority.code) return false
  const term = filter.text.trim().toLocaleLowerCase()
  return !term || issue.key.toLocaleLowerCase().includes(term) || issue.summary.toLocaleLowerCase().includes(term)
}

export function uniqueCards(pages: Pick<BoardColumn, 'data'>[]) {
  const items = new Map<string, Issue>()
  for (const page of pages) {
    for (const item of page.data) {
      const current = items.get(item.id)
      if (!current || item.version > current.version) items.set(item.id, item)
    }
  }
  return [...items.values()]
}
