import { Temporal } from '@js-temporal/polyfill'
import type { RuleCondition, RuleNode, RulePredicate } from '../../contracts/src/rules.js'
import { issuePatch } from '../../contracts/src/issues.js'
import { invalid } from './errors.js'
import { parseJql } from './jql.js'
import { workDate } from './time.js'

const editable = new Set([
  'summary',
  'description',
  'priority_id',
  'assignee_id',
  'flagged',
  'start_date',
  'due_date',
  'points',
  'original_seconds',
  'remaining_seconds',
])
const readable = new Set([
  ...editable,
  'id',
  'key',
  'type_id',
  'status_id',
  'resolution_id',
  'reporter_id',
  'assignee',
])
const lists = new Set(['children', 'links', 'labels', 'components'])
export const customKey = (key: string) => /^cf_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key)

type PredicateField = Extract<RulePredicate, { kind: 'field' }>
export type Variables = Record<string, unknown>
export function fieldValue(source: Variables, key: string) {
  if (!Object.hasOwn(source, key)) invalid('variable', 'FIELD_UNAVAILABLE')
  return source[key]
}

const variable =
  /^(issue|triggerIssue)\.([A-Za-z0-9_-]+)(?:\.(length)|(?:\.plusDays\((-?\d{1,5})\))?(?:\.format\((YYYY-MM-DD|DD\.MM\.YYYY|DD\/MM\/YYYY)\))?)$/
export function renderText(
  text: string,
  issue?: Variables,
  trigger?: Variables,
  read?: (source: 'issue' | 'triggerIssue', field: string) => void,
) {
  let offset = 0
  const output: string[] = []
  let length = 0
  const literal = (slice: string) => {
    if (slice.includes('{{') || slice.includes('}}')) invalid('variable', 'INVALID_TEMPLATE')
    output.push(slice)
  }
  for (const token of text.matchAll(/\{\{([^{}]*)\}\}/g)) {
    literal(text.slice(offset, token.index))
    offset = token.index + token[0].length
    const match = variable.exec(token[1]!.trim())
    if (!match) invalid('variable', 'INVALID_TEMPLATE')
    const [, base, field, count, days, format] = match
    const name = field!
    if (!readable.has(name) && !customKey(name) && !lists.has(name)) invalid('variable', 'UNKNOWN_FIELD')
    read?.(base === 'issue' ? 'issue' : 'triggerIssue', name)
    if ((lists.has(name) && !count) || (count && !lists.has(name) && !customKey(name)))
      invalid('variable', 'LIST_REQUIRED')
    if ((days || format) && !['due_date', 'start_date'].includes(name) && !customKey(name))
      invalid('variable', 'DATE_REQUIRED')
    if (!issue && !trigger) continue
    const value = fieldValue((base === 'issue' ? issue : trigger) ?? {}, name)
    let result: string
    if (count) {
      if (!Array.isArray(value)) invalid('variable', 'LIST_REQUIRED')
      result = String(value.length)
    } else if (days || format) {
      try {
        const date = Temporal.PlainDate.from(workDate(String(value)))
          .add({ days: Number(days ?? 0) })
          .toString()
        result =
          format && format !== 'YYYY-MM-DD'
            ? date
                .split('-')
                .reverse()
                .join(format === 'DD.MM.YYYY' ? '.' : '/')
            : date
      } catch {
        invalid('variable', 'DATE_REQUIRED')
      }
    } else {
      if (value !== null && typeof value === 'object') invalid('variable', 'SCALAR_REQUIRED')
      result = String(value ?? '')
    }
    length += result.length
    if (length > 100000) invalid('variable', 'VALUE_TOO_LONG')
    output.push(result)
  }
  literal(text.slice(offset))
  return output.join('')
}

export function compareField(a: unknown, operator: PredicateField['operator'], b?: unknown) {
  if (operator === 'EMPTY' || operator === 'NOT_EMPTY') {
    const empty = a === null || a === '' || (Array.isArray(a) && a.length === 0)
    return operator === 'EMPTY' ? empty : !empty
  }
  if (a === null || b === null) return operator === 'EQ' ? a === b : operator === 'NE' && a !== b
  if (typeof a !== typeof b || typeof a === 'object') invalid('condition', 'TYPE_MISMATCH')
  if (operator === 'EQ' || operator === 'NE') return operator === 'EQ' ? a === b : a !== b
  if ((typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string'))
    return operator === 'LT' ? a < b : a > b
  invalid('condition', 'TYPE_MISMATCH')
}

export function checkGraph(nodes: RuleNode[]) {
  if (!nodes.length || nodes.length > 50) invalid('nodes', 'LIMIT_EXCEEDED')
  const index = new Map(nodes.map((n) => [n.id, n]))
  if (index.size !== nodes.length) invalid('nodes', 'DUPLICATE_NODE')
  const queries = new Set<string>()
  const fields = new Set<string>()
  const checked = new Map<string, number>()
  const visiting = new Set<string>()
  let count = 0
  const query = (text: string) => {
    parseJql(text)
    queries.add(text)
  }
  function verifyCondition(c: RuleCondition) {
    if (++count > 50) invalid('nodes', 'LIMIT_EXCEEDED')
    if ('items' in c) c.items.forEach(verifyCondition)
    else if (c.kind === 'field') {
      if (!readable.has(c.field) && !customKey(c.field)) invalid('condition', 'UNKNOWN_FIELD')
      if (customKey(c.field)) fields.add(c.field.slice(3))
      if ((c.operator === 'EMPTY' || c.operator === 'NOT_EMPTY') !== (c.value === undefined))
        invalid('condition', 'OPERAND')
      if (c.value !== undefined && c.value !== null && !customKey(c.field)) {
        const valid = editable.has(c.field)
          ? issuePatch.safeParse({ [c.field]: c.value }).success
          : typeof c.value === 'string'
        if (!valid) invalid('condition', 'TYPE_MISMATCH')
      }
    } else if ('jql' in c) query(c.jql)
  }
  const template = (text: string) =>
    renderText(text, undefined, undefined, (_, field) => {
      if (customKey(field)) fields.add(field.slice(3))
    })
  function visit(key: string | null, depth: number) {
    if (key === null) return
    if (depth > 5) invalid('nodes', 'LIMIT_EXCEEDED')
    if (visiting.has(key)) invalid('nodes', 'CYCLE')
    if ((checked.get(key) ?? -1) >= depth) return
    const node = index.get(key)
    if (!node) invalid('nodes', 'UNKNOWN_NODE')
    visiting.add(key)
    if (!checked.has(key)) {
      if (node.kind === 'condition') {
        if ('jql' in node) query(node.jql)
        else verifyCondition(node.condition)
      } else if (node.kind === 'edit') {
        if (!editable.has(node.field) && !customKey(node.field)) invalid('field', 'UNKNOWN_FIELD')
        if (customKey(node.field)) fields.add(node.field.slice(3))
        if (typeof node.value === 'string') template(node.value)
        if (
          !customKey(node.field) &&
          !(typeof node.value === 'string' && node.value.includes('{{')) &&
          !issuePatch.safeParse({ [node.field]: node.value }).success
        )
          invalid('value', 'TYPE_MISMATCH')
      } else if ('body' in node) template(node.body)
      else if (node.kind === 'create') template(node.summary)
    }
    if (node.kind === 'condition') {
      visit(node.yes, depth + 1)
      visit(node.no, depth + 1)
    } else {
      if (node.kind === 'branch') visit(node.start, depth + 1)
      visit(node.next, depth)
    }
    visiting.delete(key)
    checked.set(key, depth)
  }
  visit(nodes[0]!.id, 0)
  if (checked.size !== nodes.length) invalid('nodes', 'UNREACHABLE')
  return { queries, fields }
}
