import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  decodeCursor,
  encodeCursor,
  pageResult,
  pageSize,
  type CursorScope,
} from '../../packages/domain/src/pagination.js'

const secret = randomBytes(32).toString('hex')
const scope: CursorScope = {
  tenant_id: randomUUID(),
  user_id: randomUUID(),
  access_revision: '17',
  query: { order: ['updated_at', 'id'], filter: { project: 'project', type: 'issue' } },
}
const position = { updated_at: '2026-04-04T00:00:00Z', id: randomUUID() }
const invalid = { code: 'CURSOR_INVALID', status: 409 }

test('A3-02 opaque, authenticated cursor binds query, identity, organization and access revision', () => {
  const cursor = encodeCursor(secret, scope, position)
  assert.notEqual(cursor, encodeCursor(secret, scope, position))
  const raw = Buffer.from(cursor.split('.')[1]!, 'base64url')
  assert.equal(raw.includes(position.id), false)
  assert.equal(raw.includes(scope.user_id), false)
  const reordered = { filter: { type: 'issue', project: 'project' }, order: ['updated_at', 'id'] }
  assert.deepEqual(decodeCursor(secret, { ...scope, query: reordered }, cursor), position)
  for (const change of [
    { tenant_id: randomUUID() },
    { user_id: randomUUID() },
    { access_revision: '18' },
    { query: { ...reordered, order: ['id', 'updated_at'] } },
    { query: null },
  ])
    assert.throws(() => decodeCursor(secret, { ...scope, ...change }, cursor), invalid)
  assert.throws(() => decodeCursor(secret + 'rotated', scope, cursor), invalid)
  for (const damaged of [
    '',
    '.',
    'v1.',
    'v2.' + cursor.split('.')[1],
    cursor + '=',
    cursor + '.extra',
    cursor.slice(0, -2),
  ]) {
    assert.throws(() => decodeCursor(secret, scope, damaged), invalid)
  }
  for (const index of [0, 15, raw.length - 1]) {
    const changed = Buffer.from(raw)
    changed[index] = changed[index]! ^ 1
    assert.throws(() => decodeCursor(secret, scope, 'v1.' + changed.toString('base64url')), invalid)
  }
})

test('A3-02 cursor expires at the exact 15-minute boundary', (t) => {
  let now = Date.parse('2026-10-25T01:30:00Z')
  t.mock.method(Date, 'now', () => now)
  const cursor = encodeCursor(secret, scope, position)
  now += 900_000 - 1
  assert.deepEqual(decodeCursor(secret, scope, cursor), position)
  now++
  assert.throws(() => decodeCursor(secret, scope, cursor), invalid)
})

test('A3-02 limit defaults to 50, bounds 1..100 and one authorized lookahead row', () => {
  assert.equal(pageSize(), 50)
  assert.equal(pageSize('1'), 1)
  assert.equal(pageSize(100), 100)
  for (const value of [0, -1, 101, 2.5, Infinity, NaN, '', '2.0', '1e1', 'foo']) {
    assert.throws(() => pageSize(value), { code: 'VALIDATION_ERROR' })
  }
  const visible = [randomUUID(), randomUUID(), randomUUID()].sort().map((id) => ({ id, version: 1 }))
  const cursorFor = (row: (typeof visible)[number]) => encodeCursor(secret, scope, row)
  const page = pageResult(visible, 2, cursorFor)
  assert.deepEqual(page.data, visible.slice(0, 2))
  assert.equal(page.has_more, true)
  assert.deepEqual(decodeCursor(secret, scope, page.next_cursor!), visible[1])
  assert.deepEqual(pageResult(visible, 3, cursorFor), { data: visible, has_more: false, next_cursor: null })
  assert.deepEqual(pageResult([], 1, cursorFor), { data: [], has_more: false, next_cursor: null })
})
