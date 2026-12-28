import assert from 'node:assert/strict'
import test from 'node:test'
import type { ReleaseRef } from '../../packages/contracts/src/releases.js'
import { canKeepDraft, hideCachedData } from '../../apps/web/src/identity.js'
import {
  applyLinks,
  canChangeLink,
  changedLinks,
  reviewLinks,
  roles,
} from '../../apps/web/src/release-draft.js'

const ref = (
  name: string,
  state: ReleaseRef['state'] = 'PLANNED',
  archived_at: string | null = null,
): ReleaseRef => ({ id: name, name, state, archived_at })
const links = (fix: ReleaseRef[] = [], affects: ReleaseRef[] = []) => ({ fix, affects })

test('P4-01 AC-P4-01: сверка всех сочетаний двух ролей сохраняет независимые правки каждого редактора', () => {
  const r = ref('Новая версия')
  const selection = (mask: number) => links(mask & 1 ? [r] : [], mask & 2 ? [r] : [])
  for (let before = 0; before < 4; before++)
    for (let draft = 0; draft < 4; draft++)
      for (let remote = 0; remote < 4; remote++) {
        const a = selection(before),
          b = selection(draft),
          c = selection(remote)
        const updated = applyLinks(c, changedLinks(a, b))
        for (const role of roles) {
          assert.deepEqual(updated[role], a[role].length === b[role].length ? c[role] : b[role])
        }
        assert.deepEqual(applyLinks(updated, changedLinks(a, b)), updated)
        assert.deepEqual(c, selection(remote))
      }
})

test('P4-03 B2-05: не терять намерения по архивным и пропавшим версиям, отделять их от доступных', () => {
  const released = ref('Выпущена', 'RELEASED')
  const archived = ref('Архивная', 'PLANNED', '2027-03-01T00:00:00Z')
  const active = ref('Доступна')
  const unknown = ref('Вне списка')
  const base = links([archived])
  const draft = links([active, unknown, released], [released])
  const review = reviewLinks(base, draft, [active, released])
  assert.equal(review.changes.length, 5)
  assert.deepEqual(
    review.blocked.map((c) => c.release.id),
    [archived.id, unknown.id, released.id],
  )
  assert.deepEqual(applyLinks(base, review.allowed), links([archived, active], [released]))
  assert.equal(reviewLinks(base, draft, [active, released, unknown]).blocked.length, 2)
  assert.equal(canChangeLink(released, 'affects', true), false)
  assert.equal(canChangeLink(released, 'affects', false), true)
  assert.equal(canChangeLink(archived, 'affects', false), false)
  assert.equal(canChangeLink(released, 'fix', true), false)
})

test('B2-05 B1-05: уже загруженная карточка допускает повтор временной ошибки, отказ и удаление скрывают её', () => {
  for (const status of [undefined, 408, 429, 500, 503]) {
    assert.equal(canKeepDraft({ status }), true)
    assert.equal(hideCachedData({ isError: true, error: { status }, data: {} }), false)
    assert.equal(hideCachedData({ isError: true, error: { status }, data: undefined }), true)
  }
  for (const status of [400, 401, 403, 404, 410, 422]) {
    assert.equal(canKeepDraft({ status }), false)
    assert.equal(hideCachedData({ isError: true, error: { status }, data: {} }), true)
  }
  assert.equal(hideCachedData({ isError: false, error: null, data: {} }), false)
})
