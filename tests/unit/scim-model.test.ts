import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  filterBy,
  patchPerson,
  patchGroup,
  ScimProblem,
  checkStamp,
} from '../../packages/domain/src/scim-model.js'
import {
  uri,
  scimUserInput,
  type ScimUser,
  type ScimGroup,
  type ScimPatch,
} from '../../packages/contracts/src/scim.js'
const patch = (...Operations: ScimPatch['Operations']): ScimPatch => ({ schemas: [uri.patch], Operations })
const meta = {
  resourceType: 'User' as const,
  created: '2026-01-01T10:00:00Z',
  lastModified: '2026-01-01T10:00:00Z',
  location: 'https://example.test/1',
  version: 'W/"1"',
}
const user: ScimUser = {
  schemas: [uri.user],
  id: randomUUID(),
  userName: 'staff@example.test',
  displayName: 'Alex',
  name: { formatted: 'Alex' },
  active: true,
  externalId: 'external-1',
  emails: [],
  meta,
}
const a = { value: randomUUID() }
const group: ScimGroup = {
  schemas: [uri.group],
  id: randomUUID(),
  displayName: 'Team',
  externalId: 'team',
  members: [a],
  meta: { ...meta, resourceType: 'Group' },
}

test('X3-02: SCIM applies attribute updates in order without changing immutable or unrelated account data', () => {
  const edit = (path: string, value: unknown) => patchPerson(user, patch({ op: 'replace', path, value }))
  assert.equal(edit('name', { givenName: 'Elsa', familyName: 'North' }).displayName, 'Elsa North')
  assert.equal(edit('name', { formatted: 'Alex L' }).displayName, 'Alex L')
  assert.equal(edit('name.formatted', 'Alex L').displayName, 'Alex L')
  assert.deepEqual(edit('emails[type eq "work"].value', user.userName).emails, [
    { value: user.userName, primary: true },
  ])
  assert.deepEqual(edit('emails', []).emails, [])
  assert.equal(edit('externalId', 'custom').externalId, 'custom')
  assert.equal(patchPerson(user, patch({ op: 'remove', path: 'externalId' })).externalId, undefined)
  for (const op of [
    { op: 'replace', path: 'name' },
    { op: 'remove' },
    { op: 'add', value: {} },
    { op: 'remove', path: 'active' },
    { op: 'replace', path: 'password', value: 'x' },
    { op: 'replace', path: 'id', value: randomUUID() },
  ])
    assert.throws(() => patchPerson(user, patch(op)), ScimProblem)
  assert.equal(scimUserInput.safeParse({ userName: user.userName, roles: ['admin'] }).success, false)
  assert.equal(user.externalId, 'external-1')
})

test('X3-02: directory links and filters handle duplicates, invalid paths and missing targets explicitly', () => {
  const next = patchGroup(group, patch({ op: 'replace', path: 'externalId', value: 'new' }))
  assert.equal(next.externalId, 'new')
  assert.equal(patchGroup(group, patch({ op: 'remove', path: 'externalId' })).externalId, undefined)
  const remove = { op: 'remove', path: 'members', value: [a] }
  assert.deepEqual(patchGroup(group, patch(remove)).members, [])
  for (const op of [
    { op: 'replace', path: 'roles', value: [] },
    { op: 'remove', path: 'displayName' },
    { op: 'remove', path: 'members', value: [{ value: randomUUID() }] },
    { op: 'add', path: 'members', value: Array.from({ length: 2000 }, () => ({ value: randomUUID() })) },
  ])
    assert.throws(() => patchGroup(group, patch(op)), ScimProblem)
  assert.deepEqual(group.members, [a])
  assert.equal(filterBy('users', 'active eq false')?.value, false)
  assert.equal(filterBy('groups', 'externalId eq "CUSTOM"')?.value, 'CUSTOM')
  for (const f of ['id eq "\\q"', 'id eq "\\u0000"', 'name eq "x"', 'id sw "x"', 'active eq "false"'])
    assert.throws(() => filterBy('users', f), ScimProblem)
  assert.doesNotThrow(() => checkStamp('W/"1"', '*'))
})
