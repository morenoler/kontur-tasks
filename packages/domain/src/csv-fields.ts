import type { CsvMapping } from '../../contracts/src/csv.js'
import type { ProjectDetail } from '../../contracts/src/types.js'
import { issuePatch, newIssue } from '../../contracts/src/issues.js'
import { invalid } from './errors.js'

function resolve<T extends { id: string; name: string; name_en?: string; code?: string }>(
  field: string,
  rows: T[],
  text: string,
) {
  const key = text.normalize('NFC').toLowerCase()
  const matches = rows.filter((r) =>
    [r.id, r.name, r.name_en, r.code].some((v) => v?.normalize('NFC').toLowerCase() === key),
  )
  if (matches.length !== 1) invalid(field, 'UNAVAILABLE_' + field.toUpperCase())
  return matches[0]!
}
function number(value: string) {
  if (!value) return null
  if (!/^\d+(?:[.,]\d+)?$/.test(value)) invalid('csv', 'INVALID_NUMBER')
  return Number(value.replace(',', '.'))
}
function flag(value: string) {
  if (['1', 'true', 'да'].includes(value.toLowerCase())) return true
  if (['0', 'false', 'нет', ''].includes(value.toLowerCase())) return false
  invalid('flagged', 'INVALID_BOOLEAN')
}
export function csvValues(project: ProjectDetail, values: CsvMapping) {
  const {
    summary,
    description,
    priority,
    assignee,
    type,
    status,
    labels,
    start_date,
    due_date,
    points,
    flagged,
    original_seconds,
    remaining_seconds,
  } = values
  const changes = {
    ...(summary !== undefined && { summary }),
    ...(description !== undefined && { description }),
    ...(priority && { priority_id: resolve('priority', project.priorities, priority).id }),
    ...(assignee !== undefined && {
      assignee_id: assignee ? resolve('assignee', project.members, assignee).id : null,
    }),
    ...(labels !== undefined && {
      labels: labels
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean),
    }),
    ...(start_date !== undefined && { start_date: start_date || null }),
    ...(due_date !== undefined && { due_date: due_date || null }),
    ...(points !== undefined && { points: number(points) }),
    ...(flagged !== undefined && { flagged: flag(flagged) }),
    ...(original_seconds !== undefined && { original_seconds: number(original_seconds) }),
    ...(remaining_seconds !== undefined && { remaining_seconds: number(remaining_seconds) }),
  }
  return {
    changes,
    type_id: type ? resolve('type', project.types, type).id : null,
    status_id: status ? resolve('status', project.statuses, status).id : null,
  }
}
export function createValues(changes: Record<string, unknown>, type_id?: string) {
  if (!type_id) invalid('type', 'TYPE_REQUIRED')
  const parsed = newIssue.safeParse({ ...changes, type_id })
  if (!parsed.success)
    invalid('csv', 'INVALID_' + String(parsed.error.issues[0]?.path[0] ?? 'FIELDS').toUpperCase())
  return parsed.data
}
export function editValues(changes: Record<string, unknown>) {
  // Key-only UPSERT rows can be parents for other records in the same file.
  if (!Object.keys(changes).length) return {}
  const parsed = issuePatch.safeParse(changes)
  if (!parsed.success)
    invalid('csv', 'INVALID_' + String(parsed.error.issues[0]?.path[0] ?? 'FIELDS').toUpperCase())
  return parsed.data
}
