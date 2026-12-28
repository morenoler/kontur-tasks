import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { ProjectUser } from '../../packages/contracts/src/types.js'
import {
  asProjectMember, formatDate, hasProjectPermission, latestWithDraft, memberDifferences, memberRoles,
  membershipBody, projectRoute, validProjectKey, validProjectName,
} from '../../apps/web/src/projects.js'

test('B2-01 форма проверяет границы имени и неизменяемого ключа проекта', () => {
  for (const key of ['AB', 'A1', 'AC09', 'SHOP', 'A123456789']) assert.ok(validProjectKey(key))
  for (const key of ['A', ' A', 'A B', '1AB', '_Z', 'ab', 'AБ', 'A1234567890']) assert.ok(!validProjectKey(key))
  assert.ok(validProjectName('  Я  '))
  assert.ok(validProjectName('📝'.repeat(120)))
  assert.ok(!validProjectName('Я'.repeat(121)))
  assert.ok(!validProjectName('  '))
})

test('B1-03 B2-06 доступ к настройкам проекта проверяется отдельно от чтения', () => {
  const operation = 'project.configure'
  assert.ok(!hasProjectPermission(undefined, operation))
  assert.ok(!hasProjectPermission({ permissions: ['project.view'], archived_at: null }, operation))
  assert.ok(!hasProjectPermission({ permissions: [operation], archived_at: '2026-01-30' }, operation))
  assert.ok(hasProjectPermission({ permissions: [operation], archived_at: null }, operation))
  assert.deepEqual(memberRoles({ role: 'guest' }), ['guest'])
  assert.deepEqual(memberRoles({ role: 'customer' }), [])
  assert.deepEqual(memberRoles({ role: 'customer' }, true), [])
  assert.deepEqual(memberRoles({ role: 'guest' }, true), ['guest'])
  assert.deepEqual(memberRoles({ role: 'member' }, true), ['project_admin', 'member', 'viewer', 'agent'])
  assert.deepEqual(memberRoles({ role: 'member' }), ['project_admin', 'member', 'viewer'])
  const member = asProjectMember({ user_id: 'p', email: 'person@example.org', name: 'Павел',
    id: 'm', role: 'guest', state: 'ACTIVE', version: 1 })
  assert.deepEqual(member, { id: 'p', name: 'Павел', assignable: false, role: 'guest' })
})

test('B1-03 A3-04 предпросмотр группы и повтор по новой версии сохраняют независимые назначения', () => {
  const anna: ProjectUser = { id: '1', name: 'Анна', role: 'project_admin', assignable: true }
  const masha: ProjectUser = { id: '2', name: 'Маша', role: 'viewer', assignable: false }
  const ivan: ProjectUser = { id: '3', name: 'Иван', role: 'member', assignable: true }
  const petr: ProjectUser = { id: '4', name: 'Пётр', role: 'viewer', assignable: false }
  const max: ProjectUser = { id: '5', name: 'Максим', role: 'member', assignable: true }
  const before = [anna, masha, ivan]
  const draft: ProjectUser[] = [anna, { ...masha, role: 'member' }, petr]
  const changes = memberDifferences(before, draft)
  assert.deepEqual(changes, [
    { id: masha.id, name: masha.name, from: 'viewer', to: 'member' },
    { id: ivan.id, name: ivan.name, from: 'member', to: null },
    { id: petr.id, name: petr.name, from: null, to: 'viewer' },
  ])
  const after = latestWithDraft(before, draft, [...before, max])
  assert.deepEqual(after, [anna, draft[1], max, petr])
  const request = membershipBody(after)
  assert.deepEqual(membershipBody(after, true), { ...request, preview: true })
  assert.equal('preview' in request, false)
  assert.deepEqual(request.members[3], { user_id: petr.id, role: 'viewer' })
})

test('B2-03 B2-05 ссылка на доску сохраняет board_id, календарная дата не зависит от зоны', () => {
  const project = { key: 'SHOP', board_id: 'x&y' }
  assert.equal(projectRoute(project, 'board'), '/p/SHOP/board?board_id=x%26y')
  assert.equal(projectRoute(project, 'settings'), '/p/SHOP/settings')
  assert.equal(formatDate('2026-03-10', 'ru', 'America/New_York'), formatDate('2026-03-10', 'ru', 'UTC'))
  assert.match(formatDate('2026-03-10T00:01:00Z', 'en', 'Europe/Moscow', true), /03:01/)
  assert.equal(formatDate('?', 'en', 'UTC'), '—')
})
