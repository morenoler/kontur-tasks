import { workLimit, workRow, type WorkRow, type WorkFile } from '../../contracts/src/portfolio-work.js'
import { invalid } from '../../domain/src/errors.js'

type Fields = Record<string, unknown>
const record = (value: unknown): value is Fields =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function pick(fields: Fields, ...keys: string[]) {
  for (const key of keys)
    if (Object.hasOwn(fields, key) && fields[key] != null && fields[key] !== '') return fields[key]
}
function text(value: unknown) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  return ''
}
function label(value: unknown) {
  return text(record(value) ? pick(value, 'name', 'displayName', 'value', 'id') : value)
}
function date(value: unknown) {
  if (value == null) return undefined
  if (typeof value !== 'string') return false
  const input = value.trim()
  if (/^\d{4}-\d{2}-\d{2}T/.test(input) && Number.isFinite(Date.parse(input))) return input.slice(0, 10)
  return input
}
function points(value: unknown) {
  if (value == null) return undefined
  if (typeof value === 'string' && /^\d+(?:[.,]\d+)?$/.test(value.trim()))
    return Number(value.trim().replace(',', '.'))
  return value
}
const key = (opts: WorkFile, k: 'team_field' | 'start_field' | 'points_field', ...defaults: string[]) =>
  opts[k] ? [opts[k]] : defaults

type Reader = { collection: string; normalize: (raw: Fields, fields: Fields, opts: WorkFile) => unknown }
export const workReaders: Record<WorkFile['source'], Reader> = {
  JIRA: {
    collection: 'issues',
    normalize(raw, fields, opts) {
      const native_id = text(raw.id)
      return {
        external_id: text(raw.key) || native_id,
        native_id: native_id || null,
        summary: text(fields.summary),
        status: label(fields.status),
        team: label(pick(fields, ...key(opts, 'team_field', 'team', 'Team'))),
        start_date: date(pick(fields, ...key(opts, 'start_field', 'startdate', 'startDate', 'start_date'))),
        due_date: date(pick(fields, 'duedate', 'dueDate', 'due_date')),
        points: points(pick(fields, ...key(opts, 'points_field', 'storyPoints', 'points', 'Story Points'))),
      }
    },
  },
  AZURE_DEVOPS: {
    collection: 'value',
    normalize(raw, fields, opts) {
      const id = text(raw.id) || text(fields['System.Id'])
      return {
        external_id: id,
        native_id: id,
        summary: text(fields['System.Title']),
        status: label(fields['System.State']),
        team: label(pick(fields, ...key(opts, 'team_field', 'System.AreaPath', 'System.TeamProject'))),
        start_date: date(pick(fields, ...key(opts, 'start_field', 'Microsoft.VSTS.Scheduling.StartDate'))),
        due_date: date(
          pick(
            fields,
            'Microsoft.VSTS.Scheduling.TargetDate',
            'Microsoft.VSTS.Scheduling.DueDate',
            'Microsoft.VSTS.Scheduling.FinishDate',
          ),
        ),
        points: points(
          pick(
            fields,
            ...key(
              opts,
              'points_field',
              'Microsoft.VSTS.Scheduling.StoryPoints',
              'Microsoft.VSTS.Scheduling.Effort',
            ),
          ),
        ),
      }
    },
  },
}

// No network or credentials. A reader only extracts typed source values, never
// issue IDs, permissions, workflow commands or a team assignment.
export function decodeWork(input: WorkFile): WorkRow[] {
  const reader = workReaders[input.source]
  let document: unknown
  try {
    document = JSON.parse(input.file.replace(/^\uFEFF/, ''))
  } catch {
    invalid('file', 'INVALID_JSON')
  }
  const list = record(document) ? pick(document, reader.collection) : document
  if (!Array.isArray(list)) invalid('file', 'EXPECTED_COLLECTION')
  if (!list.length || list.length > workLimit) invalid('file', 'BATCH_SIZE')
  const seen = new Set<string>()
  return list.map((row: unknown, index) => {
    const loc = 'file.' + (index + 1)
    if (!record(row)) invalid(loc, 'INVALID_ROW')
    const fields = Object.hasOwn(row, 'fields') ? row.fields : row
    if (!record(fields)) invalid(loc, 'INVALID_ROW')
    const result = workRow.safeParse(reader.normalize(row, fields, input))
    if (!result.success) {
      const field = result.error.issues[0]!.path[0]
      invalid(
        loc + '.' + String(field),
        field === 'team' ? 'TEAM_REQUIRED' : field === 'status' ? 'STATUS_REQUIRED' : 'INVALID_ROW',
      )
    }
    const value = result.data
    if (value.start_date && value.due_date && value.due_date < value.start_date) invalid(loc, 'INVALID_RANGE')
    for (const name of new Set([value.external_id, value.native_id])) {
      if (!name) continue
      if (seen.has(name)) invalid(loc, 'DUPLICATE_EXTERNAL_ID')
      seen.add(name)
    }
    return value
  })
}
