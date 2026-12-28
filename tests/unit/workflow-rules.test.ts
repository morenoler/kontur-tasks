import assert from 'node:assert/strict'
import { test } from 'node:test'
import { actions, conditions } from '../../packages/contracts/src/workflow-rules.js'

test('B3-03 B3-07 workflow rules reject unknown operators, arguments, versions and dynamic permissions', () => {
  const predicate = { op: 'permission', action: 'issue.close' }
  const assign = { op: 'assign', to: 'current' }
  assert.ok(conditions.safeParse({ version: 1, all: [predicate] }).success)
  assert.ok(actions.safeParse({ version: 1, items: [assign] }).success)
  for (const item of [
    { ...predicate, action: 'unknown.action' },
    { ...predicate, action: 'bulk.use' },
    { ...predicate, value: true },
    { op: 'script', source: 'true' },
  ])
    assert.ok(!conditions.safeParse({ version: 1, all: [item] }).success)
  for (const rule of [
    { version: 2, items: [] },
    { version: 1, items: [{ ...assign, to: 'owner' }] },
    { version: 1, items: [{ ...assign, unsafe: true }] },
    { version: 1, items: [assign, assign] },
    { version: 1, items: [{ op: 'script', source: 'return true' }] },
  ])
    assert.ok(!actions.safeParse(rule).success)
})

test('B3-03: guards and actions are typed and a transition cannot write the same property twice', () => {
  const id = '7c5ec863-b207-472f-8302-59617ab6f337'
  const set = { op: 'set', field_id: id, value: false }
  for (const check of [
    { op: 'role', role: 'owner' },
    { op: 'assigned_to_me', subject: id },
    { op: 'has_field', field: 'constructor' },
    { op: 'has_field', field: 'assignee.name' },
    { op: 'children_done', where: '1=1' },
  ]) {
    assert.equal(conditions.safeParse({ version: 1, all: [check] }).success, false)
  }
  const notify = { op: 'notify', to: 'reporter' }
  for (const items of [
    [set, { ...set, value: 0 }],
    [{ ...set, value: { op: 'script' } }],
    [{ op: 'flag', value: 0 }],
    [
      { op: 'assign', to: 'reporter' },
      { op: 'assign', to: 'current' },
    ],
    [notify, notify],
    [{ op: 'notify', to: 'name@example.test' }],
  ]) {
    assert.equal(actions.safeParse({ version: 1, items }).success, false)
  }
  assert.ok(actions.safeParse({ version: 1, items: [notify, set, { op: 'flag', value: true }] }).success)
})
