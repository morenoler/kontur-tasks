import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SandboxPackage, SandboxOptions } from '../../packages/contracts/src/sandbox.js'
import {
  autoMap,
  needsResolution,
  readPackage,
  targetPlan,
  canPublish,
} from '../../apps/web/src/sandbox-model.js'

const data: SandboxPackage = {
  format: 1,
  source_channel: 'preview',
  source_sandbox: true,
  project_kind: 'SOFTWARE',
  navigation: { tabs: ['summary', 'board', 'list', 'releases', 'calendar', 'timeline'], start_view: 'board' },
  workflow: {
    states: [
      { code: 'TODO', initial: true, column: 'TODO' },
      { code: 'READY', initial: false, column: 'DONE' },
    ],
    transitions: [
      { code: 'CLOSE', from: 'TODO', to: 'READY', conditions: [], actions: [], resolution_required: true },
    ],
  },
  roles: ['member', 'viewer'],
  grants: [{ role: 'member', effect: 'DENY', action: 'issue.delete' }],
  exclusions: ['IDENTITIES', 'CONNECTIONS', 'ISSUES', 'TRANSITION_NAMES'],
}
const options: SandboxOptions = {
  sandbox: false,
  channel: 'stable',
  project_id: 'project',
  roles: ['member', 'viewer', 'project_admin'],
  resolutions: [{ id: 'resolution', name: 'Решено', name_en: 'Fixed', code: 'FIXED' }],
  statuses: [
    { id: 'todo', code: 'TODO', category: 'TODO', name: 'Начало', name_en: 'Todo' },
    { id: 'old', code: 'IN_PROGRESS', category: 'IN_PROGRESS', name: 'Делаем', name_en: 'In progress' },
    { id: 'done', code: 'DONE', category: 'DONE', name: 'Готово', name_en: 'Done' },
  ],
  active_status_ids: ['todo', 'old', 'done'],
}

test('X3-04 локальный разбор пакета отклоняет личные поля, произвольные действия и неподдерживаемые версии', () => {
  assert.deepEqual(readPackage('\ufeff' + JSON.stringify(data)), data)
  for (const bad of [
    { ...data, format: 2 },
    { ...data, keys: {} },
    {
      ...data,
      workflow: {
        ...data.workflow,
        transitions: [{ ...data.workflow.transitions[0], actions: [{ op: 'send', to: 'someone' }] }],
      },
    },
  ])
    assert.equal(readPackage(JSON.stringify(bad)), null)
  assert.equal(readPackage('not-json'), null)
})

test('X3-04 разные коды статусов требуют явного сопоставления, снятые статусы и роли проверяются до публикации', () => {
  const form = autoMap(data, options)
  assert.deepEqual(form.roles, { member: 'member', viewer: 'viewer' })
  assert.equal(form.statuses.TODO, 'todo')
  assert.equal(targetPlan(data, options, form), null)
  const mapped = { ...form, statuses: { ...form.statuses, READY: 'done' } }
  assert.equal(targetPlan(data, options, { ...mapped, roles: { member: 'member', viewer: 'member' } }), null)
  assert.equal(targetPlan(data, options, { ...mapped, statuses: { TODO: 'done', READY: 'done' } }), null)
  assert.equal(needsResolution(options, 'old', 'done'), true)
  assert.equal(needsResolution(options, 'old', 'todo'), false)
  const move = { from_status_id: 'old', to_status_id: 'done' }
  assert.equal(targetPlan(data, options, { ...mapped, replacements: [move] }), null)
  assert.deepEqual(
    targetPlan(data, options, { ...mapped, replacements: [{ ...move, resolution_id: 'resolution' }] })
      ?.replacements,
    [{ ...move, resolution_id: 'resolution' }],
  )
  assert.equal(
    targetPlan(data, options, { ...mapped, replacements: [{ ...move, to_status_id: 'old' }] }),
    null,
  )
})

test('X3-04 подтверждение невозможно при истечении плана, ошибках и неполном сопоставлении', () => {
  const preview = { valid: true, errors: [], missing: [], expires_at: '2027-01-02T00:00:00Z' }
  const now = Date.parse('2027-01-01T00:00:00Z')
  assert.ok(canPublish(preview, true, now))
  assert.ok(!canPublish(preview, false, now))
  assert.ok(!canPublish(preview, true, now + 86400000))
  assert.ok(!canPublish({ ...preview, missing: ['old'] }, true, now))
  assert.ok(!canPublish({ ...preview, errors: [{ field: 'workflow', code: 'CONFLICT' }] }, true, now))
})
