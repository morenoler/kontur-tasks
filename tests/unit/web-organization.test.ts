import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  assignableRoles, canChangeMember, canLeaveOrganization, canReadTeam, changedMember, errorKey, initials, knownTimezone, roles, toneIndex,
} from '../../apps/web/src/organization.js'

test('B1-01 B1-03 личные права ограничивают доступные кнопки управления организацией', () => {
  for (const actor of roles) {
    assert.equal(canReadTeam(actor), !['guest', 'customer'].includes(actor))
    const assignable = assignableRoles(actor)
    assert.deepEqual(assignable, actor === 'owner' ? roles : actor === 'admin' ? roles.slice(1) : [])
    for (const subject of roles) assert.equal(canChangeMember(actor, subject), assignable.includes(subject))
  }
})

test('B1-01 выход требует точного названия выбранной организации', () => {
  assert.ok(canLeaveOrganization('North', 'North'))
  for (const entered of ['', ' ', 'north', 'North ', 'South']) assert.ok(!canLeaveOrganization('North', entered))
  assert.ok(!canLeaveOrganization('', ''))
})

test('A3-01 B1-03 команда изменения членства содержит лишь затронутые поля', () => {
  const active = { role: 'member', state: 'ACTIVE' } as const
  assert.deepEqual(changedMember(active, active), {})
  assert.deepEqual(changedMember(active, { ...active, role: 'admin' }), { role: 'admin' })
  assert.deepEqual(changedMember(active, { ...active, state: 'DISABLED' }), { state: 'DISABLED' })
  assert.deepEqual(changedMember(active, { role: 'guest', state: 'DISABLED' }), { role: 'guest', state: 'DISABLED' })
})

test('A3-05 B2-05 экран отказа выбирает причину без вывода необработанного текста', () => {
  for (const [status, key] of [[404, 'missing'], [403, 'denied'], [412, 'stale'], [409, 'conflict'],
    [422, 'invalid'], [400, 'invalid'], [429, 'rate'], [503, 'offline']] as const) {
    assert.equal(errorKey({ status, message: 'do not display' }), key)
  }
  for (const [code, key] of Object.entries({
    LAST_ACTIVE_OWNER: 'lastOwner', MEMBER_EXISTS: 'already', IN_PROGRESS: 'busy',
    CURSOR_INVALID: 'cursor', STALE_VERSION: 'stale', LAST_OWNER: 'lastOwner',
  })) assert.equal(errorKey({ status: 409, code }), key)
})

test('B2-05 локальные имена и поддерживаемые часовые пояса в профиле', () => {
  assert.equal(initials(' анна Петровна   Орлова '), 'АО')
  assert.equal(initials('🦉 О'), '🦉О')
  assert.equal(initials('North'), 'N')
  assert.equal(initials(''), '')
  assert.ok(toneIndex('user-id') >= 0 && toneIndex('user-id') < 6)
  assert.ok(knownTimezone('UTC'))
  assert.ok(knownTimezone('Europe/Moscow'))
  assert.ok(!knownTimezone(''))
  assert.ok(!knownTimezone('invalid/zone'))
  assert.ok(!knownTimezone('+0500'))
})
