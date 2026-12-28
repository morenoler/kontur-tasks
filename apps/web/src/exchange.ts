import type { SourceReport, SourceKind, ImportedFile } from '../../../packages/contracts/src/source-import.js'

export const sourceNames = {
  JIRA: 'Jira',
  TRELLO: 'Trello',
  ASANA: 'Asana',
  GITHUB: 'GitHub Issues',
  YOUTRACK: 'YouTrack',
  LINEAR: 'Linear',
} as const satisfies Record<SourceKind, string>
type Unmapped = SourceReport['unmapped_values'][number]
export type MappingRow = Unmapped & { selected: string }
export function addUnknown(previous: MappingRow[], unknown: Unmapped[]) {
  const known = new Set(previous.map((r) => r.field + '|' + r.value))
  const result = [...previous]
  for (const row of unknown) {
    const key = row.field + '|' + row.value
    if (!known.has(key)) {
      known.add(key)
      result.push({ ...row, selected: '' })
    }
  }
  return result
}
export function applyMapping(rows: MappingRow[]): ImportedFile['mapping'] {
  if (!rows.length || rows.some((item) => !item.selected)) return undefined
  const values = (field: MappingRow['field']): Record<string, string | null> =>
    Object.fromEntries(
      rows.filter((r) => r.field === field).map((r) => [r.value, r.selected === 'skip' ? null : r.selected]),
    )
  return { types: values('type'), statuses: values('status'), assignees: values('assignee') }
}

export function spreadsheetId(raw: string) {
  const value = raw.trim()
  const plain = /^[A-Za-z0-9_-]{1,160}$/
  if (plain.test(value)) return value
  try {
    const url = new URL(value)
    if (url.origin !== 'https://docs.google.com' || url.username || url.password) return ''
    return /^\/spreadsheets\/d\/([A-Za-z0-9_-]{1,160})(?:\/|$)/.exec(url.pathname)?.[1] ?? ''
  } catch {
    return ''
  }
}

export function spreadsheetCell(raw: string) {
  const value = raw.trim().toUpperCase()
  return /^[A-Z]{1,3}[1-9]\d{0,6}$/.test(value) ? value : ''
}
