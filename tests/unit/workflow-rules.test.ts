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
  ]) assert.ok(!conditions.safeParse({ version: 1, all: [item] }).success)
  for (const rule of [
    { version: 2, items: [] },
    { version: 1, items: [{ ...assign, to: 'owner' }] },
    { version: 1, items: [{ ...assign, unsafe: true }] },
    { version: 1, items: [assign, assign] },
    { version: 1, items: [{ op: 'script', source: 'return true' }] },
  ]) assert.ok(!actions.safeParse(rule).success)
})
