import type { SourceKind, ImportedFile, SourceReport } from '../../contracts/src/source-import.js'
import {
  CsvError,
  readCsv,
  maxCsvRows,
  type CsvMapping,
  type CsvColumn,
  arrangeRecords,
} from '../../contracts/src/csv.js'
import type { ProjectDetail } from '../../contracts/src/types.js'
import { invalid } from './errors.js'

export type SourceRow = {
  source: SourceKind
  external_id: string
  title: string
  body: string
  type: string
  status: string
  assignee: string
  parent_external_id: string
  labels: string[]
  due_date: string
}
type Obj = Record<string, unknown>
const object = (value: unknown): value is Obj => !!value && typeof value === 'object' && !Array.isArray(value)
const asObject = (value: unknown): Obj => (object(value) ? value : {})
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
function scalar(value: unknown) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  if (object(value))
    for (const field of ['name', 'displayName', 'login', 'email', 'username', 'accountId', 'id']) {
      if (typeof value[field] === 'string') return String(value[field]).trim()
    }
  return ''
}
function date(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(new Date(value).valueOf()))
    return new Date(value).toISOString().slice(0, 10)
  const raw = scalar(value)
  return /^\d{4}-\d\d-\d\dT/.test(raw) ? raw.slice(0, 10) : raw
}
function rich(raw: unknown, level = 0): string {
  if (level > 24) invalid('file', 'DOCUMENT_DEPTH')
  if (!object(raw)) return typeof raw === 'string' ? raw : ''
  if (raw.type === 'hardBreak') return '\n'
  if (typeof raw.text === 'string') return raw.text
  return array(raw.content)
    .map((v) => rich(v, level + 1))
    .join(raw.type === 'paragraph' ? '' : '\n')
}
function labels(value: unknown): string[] {
  const items = typeof value === 'string' ? value.split(/[|,]/) : array(asObject(value).nodes ?? value)
  return [...new Set(items.map(scalar).filter(Boolean))]
}

const wrappers: Record<SourceKind, string[]> = {
  JIRA: ['issues'],
  TRELLO: ['cards'],
  ASANA: ['data', 'tasks'],
  GITHUB: ['issues'],
  YOUTRACK: ['issues'],
  LINEAR: ['issues', 'nodes'],
}
function extractRows(source: SourceKind, file: string) {
  const text = file.replace(/^\uFEFF/, '').trim()
  if (!text || text.includes('\u0000')) invalid('file', 'INVALID_FILE')
  if (text.startsWith('[') || text.startsWith('{')) {
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      invalid('file', 'INVALID_JSON')
    }
    if (source === 'LINEAR' && object(data)) data = data.data ?? data
    for (const key of wrappers[source]) if (object(data) && Object.hasOwn(data, key)) data = data[key]
    if (!Array.isArray(data)) invalid('file', 'EXPECTED_COLLECTION')
    return data as unknown[]
  }
  const header = text.split(/\r?\n/, 1)[0]!
  const sep = [',', ';', '\t'].sort((a, b) => header.split(b).length - header.split(a).length)[0]!
  const { headers, rows } = readCsv(text, sep)
  return rows.map((values) => Object.fromEntries(headers.map((key, i) => [key, values[i]])))
}

type Origin = { field: string; target: CsvColumn | null; row: number }
export function decodeSource(source: SourceKind, file: string, track?: (origin: Origin) => void) {
  const extra = new Set<string>()
  const rows = extractRows(source, file)
  if (!rows.length || rows.length > maxCsvRows) invalid('file', 'BATCH_SIZE')
  const items = rows.map((entry, i): SourceRow => {
    const loc = 'file.' + (i + 1)
    if (!object(entry)) invalid(loc, 'INVALID_ROW')
    const row = { ...entry }
    if (source === 'JIRA' && object(entry.fields)) {
      Object.assign(row, Object.fromEntries(Object.entries(entry.fields).filter(([k]) => k !== '__proto__')))
      delete row.fields
    }
    const custom: Obj = {}
    if (source === 'YOUTRACK' && Array.isArray(entry.customFields)) {
      for (const field of entry.customFields) {
        const { name, value } = asObject(field)
        if (typeof name === 'string' && !['__proto__', 'constructor', 'prototype'].includes(name))
          custom[name] = value
      }
      delete row.customFields
    }
    const available = new Map(Object.keys({ ...row, ...custom }).map((k) => [k.trim().toLowerCase(), k]))
    const take = (target: CsvColumn, ...names: string[]) => {
      let value: unknown, chosen: string | undefined
      for (const name of names) {
        const token = name.toLowerCase(),
          k = available.get(token)
        if (k === undefined) continue
        const v = Object.hasOwn(row, k) ? row[k] : custom[k]
        if (value == null || value === '') {
          if (chosen !== undefined) track?.({ field: chosen, target: null, row: i })
          value = v
          chosen = k
        } else track?.({ field: k, target: null, row: i })
        available.delete(token)
      }
      if (chosen !== undefined) track?.({ field: chosen, target, row: i })
      return value
    }
    const external_id = scalar(
      take(
        'external_id',
        ...{
          JIRA: ['key', 'Issue key', 'Ключ задачи', 'id', 'Issue id'],
          TRELLO: ['id', 'Card ID', 'idShort', 'shortLink'],
          ASANA: ['gid', 'Task ID', 'id'],
          GITHUB: ['number', 'Issue Number', 'id', 'node_id'],
          YOUTRACK: ['idReadable', 'Issue ID', 'id'],
          LINEAR: ['identifier', 'id', 'Issue ID'],
        }[source],
        'external_id',
      ),
    )
    const title = scalar(
      take('summary', 'summary', 'name', 'title', 'Card Name', 'Task Name', 'Тема', 'Заголовок'),
    )
    if (!external_id || external_id.length > 255) invalid(loc, 'EXTERNAL_ID_REQUIRED')
    if (!title) invalid(loc, 'TITLE_REQUIRED')
    const body = rich(
      take('description', 'body', 'description', 'desc', 'notes', 'Card Description', 'Описание'),
    )
    const parent = take(
      'parent_external_id',
      'parent_external_id',
      'parent',
      'parent_issue',
      'parentId',
      'Parent ID',
      'Parent issue key',
      'Parent task',
      'Родитель',
    )
    const data = asObject(array(asObject(parent).issues)[0] ?? parent)
    const parent_external_id = scalar(
      data.key ?? data.gid ?? data.number ?? data.idReadable ?? data.identifier ?? data.id ?? parent,
    )
    const type = scalar(take('type', 'type', 'Issue type', 'Тип задачи', 'resource_subtype'))
    const status = scalar(take('status', 'status', 'state', 'List Name', 'Section/Column', 'Статус'))
    const assignee = scalar(take('assignee', 'assignee', 'Assignee email', 'Исполнитель'))
    const tags = labels(take('labels', 'labels', 'tags', 'Card Labels', 'Метки'))
    const due = take('due_date', 'due_date', 'dueDate', 'due', 'due_on', 'Due date', 'Срок исполнения')
    const milestone = source === 'GITHUB' ? asObject(take('due_date', 'milestone')) : {}
    for (const field of available.values()) {
      const short = field.slice(0, 180)
      if (extra.size >= 256 && !extra.has(short)) continue
      extra.add(short)
      track?.({ field: short, target: null, row: i })
    }
    return {
      source,
      external_id,
      title,
      body,
      type,
      status,
      assignee,
      parent_external_id,
      labels: tags,
      due_date: date(due ?? milestone.due_on),
    }
  })
  if (items.some((item) => Object.values(item).some((value) => String(value).includes('\0'))))
    invalid('file', 'INVALID_TEXT')
  return { items, unmapped_fields: [...extra].sort() }
}

type FieldReport = NonNullable<SourceReport['field_report']>[number]
// В отчёте остаются названия колонок и количество строк. Исходные адреса
// исполнителей, описания и значения непринятых полей в нём не хранятся.
function fieldReport(origins: Origin[], rows: CsvMapping[], items: SourceRow[], matched: Set<string>) {
  const summary = new Map<string, FieldReport>()
  for (const origin of origins) {
    const { row, target } = origin
    const field = origin.field.slice(0, 180)
    let status: FieldReport['status'] = 'SKIPPED'
    if (target && rows[row]![target]) {
      if (target === 'assignee' || target === 'status' || target === 'type') {
        if (matched.has(target + '|' + items[row]![target])) status = 'MAPPED'
      } else status = field.trim().toLowerCase() === target ? 'IMPORTED' : 'MAPPED'
    }
    const key = JSON.stringify([field, target, status])
    const previous = summary.get(key)
    if (previous) previous.count++
    else summary.set(key, { field, target, status, count: 1 })
  }
  return [...summary.values()].sort(
    (a, b) => a.field.localeCompare(b.field, 'ru') || a.status.localeCompare(b.status, 'en'),
  )
}

export function normalizeImport(input: ImportedFile, info: ProjectDetail) {
  try {
    const origins: Origin[] = []
    const { items, unmapped_fields } = decodeSource(input.source, input.file, (origin) =>
      origins.push(origin),
    )
    const report: SourceReport = {
      source: input.source,
      origin: input.origin ?? 'default',
      existing: 0,
      unmapped_fields,
      unmapped_values: [],
    }
    const options = { type: info.types, status: info.statuses, assignee: info.members }
    const lookups = {
      type: input.mapping?.types,
      status: input.mapping?.statuses,
      assignee: input.mapping?.assignees,
    }
    const unresolved = new Set<string>()
    const matched = new Set<string>()
    function resolve(field: keyof typeof options, value: string) {
      if (!value) return ''
      const lookup = lookups[field]
      if (lookup && Object.hasOwn(lookup, value)) {
        if (lookup[value]) matched.add(field + '|' + value)
        return lookup[value] ?? ''
      }
      const candidates: Array<{ id: string; name: string; name_en?: string; code?: string }> = options[field]
      const matches = candidates.filter((r) =>
        [r.id, r.name, r.name_en, r.code].some(
          (s) => s?.normalize('NFC').toLowerCase() === value.normalize('NFC').toLowerCase(),
        ),
      )
      if (matches.length === 1) {
        matched.add(field + '|' + value)
        return matches[0]!.id
      }
      const tag = field + '|' + value
      if (!unresolved.has(tag) && unresolved.size < 256) {
        unresolved.add(tag)
        report.unmapped_values.push({ field, value })
      }
      // Never silently assign a user or publish an unintended initial status.
      return value
    }
    const rows = items.map((it): CsvMapping => ({
      external_id: it.external_id,
      parent_external_id: it.parent_external_id,
      summary: it.title,
      description: it.body,
      type:
        resolve('type', it.type) ||
        (it.parent_external_id ? input.subtask_type_id : undefined) ||
        input.default_type_id,
      status: resolve('status', it.status),
      assignee: resolve('assignee', it.assignee),
      labels: it.labels.join('|'),
      due_date: it.due_date,
    }))
    report.field_report = fieldReport(origins, rows, items, matched)
    return { records: arrangeRecords(rows), report }
  } catch (e) {
    if (e instanceof CsvError) invalid(e.row ? 'file.' + e.row : 'file', e.code)
    throw e
  }
}
