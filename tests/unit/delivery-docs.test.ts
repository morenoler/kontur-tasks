import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { actionLabels } from '../../apps/web/src/policy-text.js'
import { projectActions } from '../../packages/contracts/src/project-actions.js'
import { organizationAction } from '../../packages/contracts/src/policy.js'
import { permissionsFor } from '../../packages/domain/src/permissions.js'

test('Q3-06: the operator reference covers every assignable action with current labels and default grants', () => {
  const doc = readFileSync('docs/permissions.md', 'utf8')
  const roles = ['viewer', 'guest', 'member', 'agent', 'project_admin'] as const
  const rows = doc.split(/\r?\n/).filter((line) => line.startsWith('| \u0060'))
  assert.equal(rows.length, projectActions.length)
  for (const [index, action] of projectActions.entries()) {
    const cells = rows[index]!.split('|')
      .slice(1, -1)
      .map((v) => v.trim())
    assert.deepEqual(cells.slice(0, 2), ['\u0060' + action + '\u0060', actionLabels[action][0]])
    const expected = roles.map((role) => {
      if (permissionsFor({ role, allows: [], denies: [] }).includes(action)) return 'Да'
      if (action === 'comment.internal' && ['project_admin', 'agent'].includes(role)) return 'Служба'
      return '—'
    })
    assert.deepEqual(cells.slice(2), expected, action)
  }
  for (const action of organizationAction.options) assert.ok(doc.includes('\u0060' + action + '\u0060'))
})
