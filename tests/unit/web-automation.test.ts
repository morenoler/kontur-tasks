import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { RuleNode } from '../../packages/contracts/src/rules.js'
import {
  analyse,
  insertNode,
  removeNode,
  swapWithNext,
  draftOf,
  starter,
  newNode,
  ready,
  conditionOf,
  kinds,
} from '../../apps/web/src/rule-model.js'

const assign: RuleNode = { id: 'a', kind: 'assign', user_id: 'p', next: null }
const note: RuleNode = { id: 'n', kind: 'comment', body: 'Hello', visibility: 'SHARED', next: null }
const condition: RuleNode = { id: 'c', kind: 'condition', jql: 'assignee is EMPTY', yes: null, no: null }
const branch: RuleNode = { id: 'b', kind: 'branch', target: 'PARENT', start: '', next: null }

test('X1-01 X1-03 визуальный редактор сохраняет независимость ветвей и детерминированный порядок', () => {
  const base = [condition]
  const yes = insertNode(base, 'c', 'yes', assign)
  const no = insertNode(yes, 'c', 'no', branch)
  const child = insertNode(no, 'b', 'start', note)
  const script = insertNode(child, 'b', 'next', { ...assign, id: 'end' })
  assert.equal(analyse(script).error, undefined)
  assert.deepEqual(
    analyse(script).rows.map((r) => [r.id, r.depth]),
    [
      ['c', 0],
      ['a', 1],
      ['b', 1],
      ['n', 2],
      ['end', 1],
    ],
  )
  assert.equal(condition.yes, null)
  assert.equal(condition.no, null)
  assert.deepEqual(
    removeNode(script, 'b').map((n) => n.id),
    ['c', 'a', 'end'],
  )
  assert.deepEqual(
    removeNode(script, 'c', 'no').map((n) => n.id),
    ['b', 'n', 'end'],
  )
  assert.deepEqual(removeNode(script, 'c', 'yes'), [assign])
  assert.equal(analyse(removeNode(script, 'n')).error, 'incompleteBranch')
})

test('X1-01 B2-05 вставка и клавиатурное перемещение не теряют соседние шаги', () => {
  const update = insertNode([note], null, 'next', assign)
  const both = insertNode(update, 'a', 'next', { ...assign, id: 'f' })
  assert.deepEqual(
    both.map((n) => n.id),
    ['a', 'f', 'n'],
  )
  const rotated = swapWithNext(both, 'a')
  assert.deepEqual(
    rotated.map((n) => n.id),
    ['f', 'a', 'n'],
  )
  assert.deepEqual(
    swapWithNext(rotated, 'a').map((n) => n.id),
    ['f', 'n', 'a'],
  )
  const branches = insertNode(both, null, 'next', condition)
  assert.deepEqual(
    swapWithNext(branches, 'a').map((n) => n.id),
    ['c', 'f', 'a', 'n'],
  )
  assert.deepEqual(swapWithNext(branches, 'c'), branches)
  assert.deepEqual(swapWithNext(branches, 'n'), branches)
  assert.deepEqual(removeNode([note], 'n'), [])
  assert.deepEqual(note.next, null)
})

test('X1-01 X1-04 перед записью проверяются петли, битые связи, лимиты и совместные участки графа', () => {
  assert.equal(analyse([]).error, 'emptyGraph')
  assert.equal(analyse([assign, assign]).error, 'invalidGraph')
  assert.equal(analyse([{ ...assign, next: 'missing' }]).error, 'invalidGraph')
  assert.equal(
    analyse([
      { ...assign, next: 'n' },
      { ...note, next: 'a' },
    ]).error,
    'invalidGraph',
  )
  assert.equal(analyse([condition, assign]).error, 'invalidGraph')
  const shared = [{ ...condition, yes: 'a', no: 'a' }, assign]
  assert.equal(analyse(shared).error, undefined)
  assert.equal(analyse(shared).rows.at(-1)?.reference, true)
  assert.deepEqual(removeNode(shared, 'c', 'no'), [assign])
  const deep = Array.from({ length: 6 }, (_, i) => ({
    ...condition,
    id: 'c' + i,
    yes: i === 5 ? 'a' : 'c' + (i + 1),
  }))
  assert.equal(analyse([...deep, assign]).error, 'tooDeep')
  assert.equal(analyse([...deep.slice(1), assign]).error, undefined)
  const long = Array.from({ length: 51 }, (_, i) => ({
    ...assign,
    id: 'n' + i,
    next: i === 50 ? null : 'n' + (i + 1),
  }))
  assert.equal(analyse(long).error, 'tooMany')
  assert.equal(analyse(long.slice(1)).error, undefined)
})

test('X1-01 X1-02 шаблоны проверяют область, используют зону пользователя и не пересылают метаданные', () => {
  const draft = starter('deadline', 'project', 'person', 'Europe/Berlin', 'ru')
  assert.deepEqual(draft.scope, { kind: 'PROJECT', project_id: 'project' })
  assert.equal(draft.actor_id, null)
  assert.deepEqual(draft.trigger, {
    event: 'schedule',
    time: '09:00',
    days: [1],
    time_zone: 'Europe/Berlin',
    jql: 'due < startOfDay() AND statusCategory != Done',
  })
  assert.equal(analyse(draft.nodes).error, undefined)
  const record = {
    ...draft,
    id: '1',
    version: 7,
    actor_id: 'server',
    owner_id: 'u',
    state: 'ENABLED' as const,
    revision: 1,
    service_actor: true,
    allow_chaining: false,
  }
  assert.deepEqual(draftOf(record), draft)
  assert.equal(starter('defect', 'project', 'user', 'UTC', 'en').nodes[2]?.kind, 'comment')
  assert.ok(newNode('comment', draft.nodes).id)
})

test('X1-03 X1-04 вложенные проверки и пустые действия нельзя сохранить', () => {
  for (const name of ['role', 'jql', 'related', 'and', 'or', 'not', 'field'] as const) {
    const value = conditionOf(name)
    assert.ok(ready({ id: 'c', kind: 'condition', yes: 'a', no: null, condition: value }))
  }
  assert.equal(
    ready({
      id: 'c',
      kind: 'condition',
      yes: 'a',
      no: null,
      condition: { kind: 'or', items: [{ kind: 'jql', jql: '  ' }] },
    }),
    false,
  )
  assert.equal(
    ready({
      id: 'c',
      kind: 'condition',
      yes: 'a',
      no: null,
      condition: { kind: 'field', field: 'summary', operator: 'EQ' },
    }),
    false,
  )
  for (const kind of kinds)
    assert.equal(ready(newNode(kind, [])), ['condition', 'edit', 'assign'].includes(kind))
  assert.ok(ready({ id: 'm', kind: 'transition', transition_id: '1', next: null }))
  assert.equal(ready({ id: 'h', kind: 'http', connection_id: '1', body: '   ', next: null }), false)
  assert.equal(newNode('assign', [{ ...assign, id: 'step2' }]).id, 'step3')
})
