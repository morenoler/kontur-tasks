import { validKey } from './issue-model.js'

export const fields = [
  'project', 'issue', 'summary', 'type', 'status', 'statusCategory', 'assignee', 'reporter', 'priority',
  'resolution', 'parent', 'due', 'created', 'updated', 'points', 'labels', 'component', 'fixVersion', 'sprint',
] as const
export type Field = typeof fields[number]
export const columns = [
  'key', 'summary', 'type', 'project', 'status', 'assignee', 'priority', 'due', 'reporter', 'resolution', 'parent',
  'created', 'updated', 'points', 'labels', 'component', 'fixVersion', 'sprint',
] as const
export type Column = typeof columns[number]
export const defaultColumns: Column[] = ['key', 'summary', 'status', 'assignee', 'priority', 'due']
export const allIssues = 'project IS NOT EMPTY'
export const directions = ['ASC', 'DESC'] as const
export type Sort = { field: Field; direction: typeof directions[number] }
export type Clause = { field: Field; operator: string; value: string }
export const emptyClause = (): Clause => ({ field: 'summary', operator: '~', value: '' })

export function operations(field: Field) {
  const values = ['=', '!=']
  if (field === 'summary') values.unshift('~')
  if (['due', 'created', 'updated', 'priority', 'points'].includes(field)) values.push('<', '<=', '>', '>=')
  if (['assignee', 'resolution', 'parent', 'due', 'project', 'reporter', 'points', 'labels', 'component', 'fixVersion', 'sprint'].includes(field)) {
    values.push('IS EMPTY', 'IS NOT EMPTY')
  }
  return values
}

function fieldName(value: string) {
  return fields.find((field) => field.toLowerCase() === value.toLowerCase())
}

export function asValue(field: Field, input: string) {
  const value = input.trim()
  if (['assignee', 'reporter'].includes(field) && /^currentuser\(\)$/i.test(value)) return 'currentUser()'
  if (['due', 'created', 'updated'].includes(field) && /^startofday\(\)$/i.test(value)) return 'startOfDay()'
  if (field === 'points' && /^-?\d+(?:[.,]\d+)?$/.test(value)) return value.replace(',', '.')
  return JSON.stringify(value)
}

export function buildFilter(clauses: Clause[]) {
  return clauses.map(({ field, operator, value }) => {
    if (!operations(field).includes(operator)) throw new TypeError('Invalid operator')
    const suffix = operator.endsWith('EMPTY') ? '' : ' ' + asValue(field, value)
    return field + ' ' + operator + suffix
  }).join(' AND ') || allIssues
}

export function quickFilter(input: string) {
  const value = input.trim()
  if (!value) return allIssues
  if (validKey(value.toUpperCase())) return 'issue = ' + value.toUpperCase()
  return 'summary ~ ' + JSON.stringify(value)
}

// Split only an unquoted top-level ORDER BY. A phrase inside a summary is ordinary search text.
export function splitOrder(jql: string) {
  let quote = false
  let depth = 0
  for (let i = 0; i < jql.length; i++) {
    const char = jql[i]
    if (quote && char === '\\') { i++; continue }
    if (char === '"') { quote = !quote; continue }
    if (quote) continue
    if (char === '(') depth++
    if (char === ')') depth--
    if (depth !== 0 || !/\s/.test(char!)) continue
    const order = /^\s+order\s+by\s+/i.exec(jql.slice(i))
    if (order) return { expression: jql.slice(0, i).trim(), order: jql.slice(i + order[0].length).trim() }
  }
  return { expression: jql.trim(), order: '' }
}

export function singleSort(order: string): Sort | null {
  const parsed = /^([a-z]+)(?:\s+(asc|desc))?$/i.exec(order.trim())
  const field = parsed ? fieldName(parsed[1]!) : undefined
  return field ? { field, direction: parsed?.[2]?.toUpperCase() === 'DESC' ? 'DESC' : 'ASC' } : null
}

export function sortQuery(jql: string, field: Field) {
  const { expression, order } = splitOrder(jql)
  const current = singleSort(order)
  const direction = current?.field === field && current.direction === 'ASC' ? 'DESC' : 'ASC'
  const predicate = validKey(expression.toUpperCase()) ? quickFilter(expression) : expression || allIssues
  return predicate + ' ORDER BY ' + field + ' ' + direction
}

// The basic editor accepts only conjunctions it can reproduce without dropping semantics.
export function parseBasic(query: string): Clause[] | null {
  const { expression } = splitOrder(query)
  if (expression === allIssues || !expression) return []
  if (validKey(expression.toUpperCase())) return [{ field: 'issue', operator: '=', value: expression.toUpperCase() }]
  let text = expression
  const result: Clause[] = []
  while (text) {
    const condition = /^([a-z]+)\s*(IS\s+(?:NOT\s+)?EMPTY\b|!=|>=|<=|=|<|>|~)\s*/i.exec(text)
    if (!condition) return null
    const field = fieldName(condition[1]!)
    const operator = condition[2]!.toUpperCase().replace(/\s+/g, ' ')
    if (!field || !operations(field).includes(operator)) return null
    text = text.slice(condition[0].length)
    let value = ''
    if (!operator.endsWith('EMPTY')) {
      const match = /^(?:"(?:[^"\\]|\\.)*"|currentUser\(\)|startOfDay\(\)|-?\d+(?:\.\d+)?|[a-z][a-z0-9_-]*)(?=\s|$)/i.exec(text)
      if (!match) return null
      const token = match[0]
      if (/^-?\d/.test(token) && field !== 'points') return null
      if (field === 'points' && !/^-?\d/.test(token)) return null
      if (token.startsWith('"')) {
        try { value = JSON.parse(token) as string } catch { return null }
        if (value !== value.trim() || !asValue(field, value).startsWith('"')) return null
      } else {
        value = token
        if (token.endsWith('()') && asValue(field, token).startsWith('"')) return null
      }
      text = text.slice(token.length).trimStart()
    }
    result.push({ field, operator, value })
    if (!text) break
    const next = /^and\s+/i.exec(text)
    if (!next) return null
    text = text.slice(next[0].length)
    if (!text) return null
  }
  return result
}

export function visibleColumns(input: string[] | null): Column[] {
  const valid = input?.filter((item): item is Column => columns.some((field) => field === item))
  if (!valid?.length) return [...defaultColumns]
  return [...new Set<Column>(['key', 'summary', ...valid])]
}

export function projectQuery(key: string, params: URLSearchParams) {
  const clauses: Clause[] = [{ field: 'project', operator: '=', value: key }]
  for (const field of ['status', 'type', 'priority', 'assignee'] as const) {
    const value = params.get(field)
    if (!value) continue
    clauses.push({
      field,
      operator: field === 'assignee' && value === 'empty' ? 'IS EMPTY' : '=',
      value,
    })
  }
  const q = params.get('q')?.trim()
  const search = q ? ' AND ' + quickFilter(q) : ''
  const sort = singleSort(params.get('sort') ?? '')
  return buildFilter(clauses) + search + (sort ? ' ORDER BY ' + sort.field + ' ' + sort.direction : '')
}
