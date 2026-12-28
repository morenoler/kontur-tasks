import type { Issue, Status, Transition } from '../../../packages/contracts/src/types.js'
import type { BoardInput, BoardLayout, BoardView } from '../../../packages/contracts/src/boards.js'
import type { BoardCard } from './read-models.js'

type ColumnTarget = { id: string; statuses: Pick<Status, 'id'>[] }
export type BoardFilter = { text: string; assignee: string; priority: string }

export function allowedTargets(
  source: string,
  columns: ColumnTarget[],
  available: Pick<Transition, 'to_status'>[],
) {
  const availableIds = new Set(available.map((item) => item.to_status.id))
  return new Set(
    columns
      .filter(
        (column) => column.id !== source && column.statuses.some((status) => availableIds.has(status.id)),
      )
      .map((column) => column.id),
  )
}

export function matchesCard(
  issue: Pick<Issue, 'key' | 'summary' | 'assignee_id' | 'priority'>,
  filter: BoardFilter,
) {
  if (
    filter.assignee === 'empty'
      ? !!issue.assignee_id
      : filter.assignee && filter.assignee !== issue.assignee_id
  )
    return false
  if (filter.priority && filter.priority !== issue.priority.code) return false
  const term = filter.text.trim().toLocaleLowerCase()
  return (
    !term || issue.key.toLocaleLowerCase().includes(term) || issue.summary.toLocaleLowerCase().includes(term)
  )
}

export function uniqueCards<T extends Issue>(pages: { data: T[] }[]) {
  const items = new Map<string, T>()
  for (const page of pages) {
    for (const item of page.data) {
      const current = items.get(item.id)
      if (!current || item.version > current.version) items.set(item.id, item)
    }
  }
  return [...items.values()]
}

export function boardDraft(board: BoardView, create: boolean): BoardInput {
  return {
    name: create ? '' : board.name,
    kind: board.kind,
    project_id: board.project_id,
    filter_id: board.filter_id,
    home_project_id: board.home_project_id,
    parallel_sprints: board.parallel_sprints,
    estimate_unit: board.estimate_unit,
    layout: board.layout,
    columns: board.columns.map(({ id, name, name_en, statuses, wip_min, wip_max, include_subtasks }) => ({
      ...(create ? {} : { id }),
      name,
      name_en,
      wip_min,
      wip_max,
      include_subtasks,
      status_ids: statuses.map((s) => s.id),
    })),
    quick_filters: board.quick_filters.map(({ id, name, query }) => ({
      ...(create ? {} : { id }),
      name,
      query: query ?? '',
    })),
  }
}

export function mappedColumns(columns: BoardInput['columns'], statuses: Status[]) {
  const open = new Set(statuses.filter((s) => s.category !== 'DONE').map((s) => s.id))
  const done = statuses.filter((s) => s.category === 'DONE').map((s) => s.id)
  return columns.map((column, index) => ({
    ...column,
    status_ids: index === columns.length - 1 ? done : column.status_ids.filter((id) => open.has(id)),
  }))
}

export function groupCards(cards: BoardCard[], mode: BoardLayout['swimlanes'] | 'VERSION') {
  const groups = new Map<string, { id: string; name: string; items: BoardCard[] }>()
  for (const card of cards) {
    const id = card.lane?.id ?? ''
    if (!groups.has(id)) groups.set(id, { id, name: card.lane?.name ?? '', items: [] })
    groups.get(id)!.items.push(card)
  }
  return [...groups.values()].sort((a, b) => {
    if (!a.id || !b.id) return Number(!a.id) - Number(!b.id)
    return mode === 'QUERY' ? Number(a.id) - Number(b.id) : a.name.localeCompare(b.name)
  })
}

export function cardColor(issue: Issue, rule: BoardLayout['color_by']) {
  if (rule === 'NONE') return undefined
  if (rule === 'PRIORITY') {
    const colors: Record<string, string> = {
      CRITICAL: '#bb3631',
      HIGH: '#e38534',
      NORMAL: '#5484c1',
      LOW: '#3b998c',
    }
    return colors[issue.priority.code] ?? '#7d63bb'
  }
  const id = rule === 'TYPE' ? issue.type_id : issue.assignee_id
  if (!id) return '#aebacd'
  let value = 0
  for (const ch of id) value = (value * 31 + ch.charCodeAt(0)) % 360
  return 'hsl(' + value + ' 54% 49%)'
}
