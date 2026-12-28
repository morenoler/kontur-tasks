import { test } from 'node:test'
import assert from 'node:assert/strict'
import { profileChanges, grantFor } from '../../apps/web/src/brand-model.js'

const current = {
  active: true,
  writable: ['notes', 'terms', 'products', 'organizations'] as (
    'notes' | 'terms' | 'products' | 'organizations'
  )[],
  terms: 'Пн-Пт',
  products: ['Контур'],
}
const draft = { active: false, products: 'Контур', terms: 'Пн-Пт', notes: '', organizations: [] as string[] }
test('S3-05 явное исключение без разрешений перекрывает право роли', () => {
  const role = [{ field: 'notes' as const, can_read: true, can_write: true }]
  const block = [{ field: 'notes' as const, can_read: false, can_write: false }]
  assert.deepEqual(grantFor('notes', role, block), block[0])
  assert.deepEqual(grantFor('notes', role, []), role[0])
  assert.deepEqual(grantFor('terms', role, []), { field: 'terms', can_read: false, can_write: false })
})
test('S3-05 скрытые значения не стираются при сохранении видимого поля', () => {
  assert.deepEqual(profileChanges(current, draft, [], false), {})
  assert.deepEqual(profileChanges(current, { ...draft, terms: 'Новые' }, [], false), { terms: 'Новые' })
  assert.deepEqual(profileChanges(current, { ...draft, notes: 'Правка' }, ['notes'], false), {
    notes: 'Правка',
  })
  assert.deepEqual(profileChanges(current, draft, ['notes', 'organizations'], true), {
    notes: '',
    org_ids: [],
    active: false,
  })
  assert.deepEqual(
    profileChanges({ ...current, writable: [] }, { ...draft, notes: 'Скрыть' }, ['notes'], false),
    {},
  )
})
