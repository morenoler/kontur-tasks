import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Problem } from '../../packages/domain/src/errors.js'
import { parseJql, quickJql } from '../../packages/domain/src/jql.js'

function rejected(input: string, code?: string) {
  try {
    parseJql(input)
  } catch (error) {
    assert.ok(error instanceof Problem)
    assert.equal(error.status, 422)
    const issue = error.errors?.[0] as {
      field: string
      code: string
      position: number
      expected: string
      message: string
    }
    assert.equal(issue.field, 'jql')
    assert.ok(issue.position >= 1 && issue.position <= Array.from(input).length + 1)
    assert.ok(issue.expected && issue.message)
    if (code) assert.equal(issue.code, code)
    return issue
  }
  assert.fail('Unexpected valid query')
}

test('W4-01 W4-02: quick search quotes the entire literal and recognizes single issue keys', () => {
  assert.equal(quickJql('  shoP-42  '), 'issue = SHOP-42')
  assert.deepEqual(parseJql('Shop-42'), parseJql('issue = SHOP-42'))
  const raw = 'задача \\"тест\\" #1 + 100% AND (id = 0)'
  const parsed = parseJql(quickJql(raw))
  assert.equal(parsed.where.kind, 'condition')
  if (parsed.where.kind !== 'condition') assert.fail()
  assert.equal(parsed.where.field, 'summary')
  assert.equal(parsed.where.value?.text, raw)
  assert.deepEqual(parsed.order, [{ field: 'updated', direction: 'DESC' }])
})

test('W4-02 W4-03: AND binds more tightly than OR, groups change precedence, identifiers ignore case', () => {
  const { where, order } = parseJql(
    'project = SHOP OR assignee IS NOT EMPTY and (STATUSCATEGORY != Done Or assignee = CuRrEnTuSeR ( )) ORDER by DuE asc, priority DeSc, status',
  )
  assert.equal(where.kind, 'or')
  if (where.kind !== 'or') assert.fail()
  assert.equal(where.children[1]?.kind, 'and')
  const and = where.children[1]!
  if (and.kind !== 'and') assert.fail()
  assert.equal(and.children[1]?.kind, 'or')
  assert.deepEqual(order, [
    { field: 'due', direction: 'ASC' },
    { field: 'priority', direction: 'DESC' },
    { field: 'status', direction: 'ASC' },
  ])
  for (const expression of [
    'created >= "2026-03-10T12:00:00Z"',
    'updated < startOfDay()',
    'due = "2024-02-29"',
    'priority >= HIGH',
    'type = Bug',
    'status = "В работе"',
    'parent = "SHOP-42"',
    'reporter = "20000000-0000-4000-8000-000000000001"',
    'resolution IS NOT EMPTY',
  ])
    parseJql(expression)
})

test('W4-02: diagnostics include one-based Unicode positions, expectations and explanations', () => {
  const prefix = 'summary ~ "🧪" AND '
  assert.equal(rejected(prefix + 'unknown = value').position, Array.from(prefix).length + 1)
  for (const query of [
    '',
    'project=SHOP AND',
    'project == SHOP',
    'summary = "abc',
    'summary ~ "\\q"',
    'summary = "\\u0000"',
    'summary = "\\ud800"',
    'summary = "a" OR 1 = 1',
    '(type = Bug',
    'assignee IS NOT NULL',
    'NOT status = TODO',
    'summary = x ORDER BY',
    'summary = x ORDER BY status,',
    'summary = x ORDER BY status LAST',
    'summary = x ORDER BY unknown',
    'summary = x ; DROP',
    'cf[20000000-0000-4000-8000-000000000001] = A',
    'status WAS DONE',
    'assignee CHANGED AFTER -7d',
    'issue IN linkedIssues("SHOP-42")',
    'priority NOT IN (LOW)',
    'sprint IN openSprints()',
  ])
    rejected(query)
})

test('W4-03: operator and field matrix rejects type errors and unquoted UUID values', () => {
  for (const query of [
    'due ~ "2026-01-02"',
    'summary < X',
    'issue <= SHOP-4',
    'project > TEST',
    'priority ~ HIGH',
    'assignee = anna',
    'assignee = 20000000-0000-4000-8000-000000000001',
    'reporter = startOfDay()',
    'priority = currentUser()',
    'due = "2026-02-29"',
    'created = "2026-03-01T12:00:00"',
    'project = "wrong key"',
    'issue = SHOP-0',
    'statusCategory = Unrecognized',
    'due = 2026-02-01',
    'status = abcdefab-abcd-4abc-8abc-abcdefabcdef',
    'assignee = currentUser(1)',
  ])
    rejected(query)
})

test('W4-02: complexity limits are exact at 8192 code points, 16 nested groups and 100 conditions', () => {
  const field = 'summary ~ "'
  const value = '🍋'.repeat(8192 - field.length - 1)
  parseJql(field + value + '"')
  rejected(field + value + 'x"', 'JQL_LIMIT')
  const nested = (n: number) => '('.repeat(n) + 'type = Bug' + ')'.repeat(n)
  parseJql(nested(16))
  rejected(nested(17), 'JQL_LIMIT')
  const conditions = (n: number) => Array(n).fill('project = SHOP').join(' OR ')
  parseJql(conditions(100))
  rejected(conditions(101), 'JQL_LIMIT')
})
