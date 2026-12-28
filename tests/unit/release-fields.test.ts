import assert from 'node:assert/strict'
import test from 'node:test'
import type { Release } from '../../packages/contracts/src/releases.js'
import { compareRelease, releaseBody, releaseDraft } from '../../apps/web/src/release-fields.js'

const planned: Release = {
  id: 'r',
  project_id: 'p',
  name: 'Май',
  description: 'Перечень',
  version: 1,
  state: 'PLANNED',
  start_date: '2027-05-10',
  target_date: '2027-05-25',
  archived_at: null,
  merged_into_id: null,
  released_at: null,
}

test('P4-01 B2-05: различать совпавшие, независимые и спорные правки, обновлять только изменённые поля', () => {
  const local = { ...releaseDraft(planned), name: ' Июнь ', description: 'Список правок', start_date: '' }
  const latest = { ...planned, version: 2, name: 'Июнь', description: 'Программа', target_date: '2027-06-05' }
  const review = compareRelease(planned, local, latest)
  assert.deepEqual(review.incoming, ['name', 'description', 'target_date'])
  assert.deepEqual(review.conflicts, ['description'])
  assert.equal(review.before.description, 'Перечень')
  assert.equal(review.remote.description, 'Программа')
  assert.equal(review.mine.description, 'Список правок')
  assert.deepEqual(review.combined, {
    name: 'Июнь',
    description: 'Список правок',
    start_date: '',
    target_date: '2027-06-05',
  })
  assert.deepEqual(releaseBody(review.combined, latest), { description: 'Список правок', start_date: null })
  assert.deepEqual(releaseBody({ ...review.combined, description: review.remote.description }, latest), {
    start_date: null,
  })
  assert.equal(local.name, ' Июнь ')
})

test('P4-01: новое имя нормализуется, пустые даты передаются как null, равная серверу правка не требует команды', () => {
  const local = { ...releaseDraft(), name: '  И\u0306  ' }
  assert.deepEqual(releaseBody(local), { name: 'Й', description: '', start_date: null, target_date: null })
  const current = { ...planned, version: 2, name: 'Й', description: '', start_date: null, target_date: null }
  assert.deepEqual(compareRelease(planned, local, current).conflicts, [])
  assert.deepEqual(releaseBody(local, current), {})
  assert.deepEqual(compareRelease(planned, releaseDraft(planned), { ...planned, version: 4 }).incoming, [])
})
