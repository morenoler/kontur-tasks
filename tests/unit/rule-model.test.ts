import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exampleId } from '../../packages/contracts/src/base.js'
import {
  ruleDraft,
  ruleOperations,
  type RuleNode,
  type RecurrenceInput,
} from '../../packages/contracts/src/rules.js'
import { checkGraph, renderText, compareField } from '../../packages/domain/src/rule-model.js'
import { nextRecurrence, shiftDate } from '../../packages/domain/src/rule-time.js'

const comment = {
  id: 'done',
  kind: 'comment',
  body: 'Готово {{issue.key}}',
  visibility: 'SHARED',
  next: null,
} as const
const draft = {
  name: 'Уведомить коллег',
  scope: { kind: 'PROJECT', project_id: exampleId },
  trigger: { event: 'issue.updated' },
  nodes: [comment],
}

test('X1-01 X1-03 X1-04: rule API and graph reject unknown nodes, unsafe variables and incoherent paths', () => {
  for (const op of ruleOperations) {
    const sample = op.examples[0]
    if (op.request) assert.ok(op.request.safeParse(sample.body).success, op.id)
    if (op.response) assert.ok(op.response.safeParse(sample.result).success, op.id)
  }
  assert.ok(ruleDraft.safeParse(draft).success)
  assert.equal(
    ruleDraft.safeParse({ ...draft, scope: { kind: 'PROJECT_SET', project_ids: [exampleId, exampleId] } })
      .success,
    false,
  )
  for (const bad of [
    { ...comment, kind: 'script' },
    { ...comment, execute: 'unsafe' },
    { ...comment, body: '\0' },
    { ...comment, id: 'x y' },
  ]) {
    assert.equal(ruleDraft.safeParse({ ...draft, nodes: [bad] }).success, false)
  }
  for (const path of [
    [comment, comment],
    [{ ...comment, next: 'not_found' }],
    [{ ...comment, next: 'done' }],
    [{ ...comment, id: 'unused' }, comment],
    [{ ...comment, body: '{{issue.constructor}}' }],
    [{ ...comment, body: '{{issue.key}} {{no.end' }],
    [{ ...comment, body: '{{issue.labels.format(DD.MM.YYYY)}}' }],
    [{ ...comment, body: '{{issue.due_date.plusDays(2).constructor()}}' }],
    [{ id: 'loop', kind: 'branch', target: 'CHILDREN', start: 'loop', next: null }],
    Array.from({ length: 51 }, (_, i) => ({
      ...comment,
      id: String(i),
      next: i < 50 ? String(i + 1) : null,
    })),
  ] as RuleNode[][])
    assert.throws(() => checkGraph(path))
  const branch = (id: string, start: string): RuleNode => ({
    kind: 'branch',
    id,
    target: 'PARENT',
    start,
    next: null,
  })
  const five = [
    branch('a', 'b'),
    branch('b', 'c'),
    branch('c', 'd'),
    branch('d', 'e'),
    branch('e', 'done'),
    comment,
  ]
  checkGraph(five)
  assert.throws(() => checkGraph([branch('x', 'a'), ...five]))
  checkGraph([{ id: 'cond', kind: 'condition', jql: 'type = Bug', yes: 'done', no: null }, comment])
})

test('X1-03: templates read named values, distinguish trigger and branch, honor field types and never evaluate values', () => {
  const values = { key: 'A-1', summary: '{{issue.key}}', due_date: '2027-01-31', children: [1, 2] }
  const out = renderText(
    '{{triggerIssue.key}}: {{issue.key}} {{issue.summary}} {{issue.children.length}} {{issue.due_date.plusDays(2).format(DD.MM.YYYY)}}',
    values,
    { ...values, key: 'B-2' },
  )
  assert.equal(out, 'B-2: A-1 {{issue.key}} 2 02.02.2027')
  assert.throws(() => renderText('{{issue.cf_' + exampleId + '}}', values, values))
  assert.throws(() => renderText('{{issue.children}}', values, values))
  assert.throws(() => renderText('{{issue.key.length}}', values, values))
  assert.equal(compareField(10, 'GT', 2), true)
  assert.equal(compareField(null, 'EMPTY'), true)
  assert.equal(compareField(false, 'NOT_EMPTY'), true)
  assert.equal(compareField('2027-03-01', 'LT', '2027-04-01'), true)
  assert.throws(() => compareField(10, 'EQ', '10'))
})

const series: RecurrenceInput = {
  anchor_date: '2027-01-31',
  interval: 1,
  frequency: 'MONTH',
  time: '09:00',
  time_zone: 'Europe/Moscow',
  mode: 'CALENDAR',
  shift_dates: true,
  end_date: null,
  paused: false,
  include_children: true,
}
test('X1-06 AC-X1-03: recurrence pins the original day, shifts planned dates and handles zones, pause and end', () => {
  const next = (at: string, input: RecurrenceInput = series) =>
    nextRecurrence(input, new Date(at))?.toISOString()
  assert.equal(next('2027-01-31T06:00:00Z'), '2027-02-28T06:00:00.000Z')
  assert.equal(next('2027-02-28T06:00:00Z'), '2027-03-31T06:00:00.000Z')
  assert.equal(next('2028-01-31T06:00:00Z'), '2028-02-29T06:00:00.000Z')
  assert.equal(next('2027-01-01T00:00:00Z'), '2027-01-31T06:00:00.000Z')
  assert.equal(next('2027-01-31T06:00:00Z', { ...series, end_date: '2027-02-27' }), undefined)
  assert.equal(
    next('2027-01-31T06:00:00Z', { ...series, end_date: '2027-02-28' }),
    '2027-02-28T06:00:00.000Z',
  )
  assert.equal(next('2027-01-31T06:00:00Z', { ...series, paused: true }), undefined)
  assert.equal(
    next('2027-01-31T06:00:00Z', { ...series, frequency: 'WEEK', interval: 3 }),
    '2027-02-21T06:00:00.000Z',
  )
  assert.equal(
    next('2027-03-27T05:00:00Z', { ...series, frequency: 'DAY', time_zone: 'Europe/Berlin', time: '02:25' }),
    '2027-03-28T01:00:00.000Z',
  )
  assert.equal(shiftDate('2027-01-30', '2027-01-31', '2027-02-28'), '2027-02-27')
  assert.equal(shiftDate(null, '2027-01-31', '2027-02-28'), null)
})
