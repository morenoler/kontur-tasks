import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'

const post = (body: unknown) => ({ method: 'POST' as const, body, key: randomUUID() })
const put = { method: 'PUT' as const }
const project = '/projects/' + smokeProjects.north
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const owner = await f.login('owner@north.test')
  const info = (await anna.send(project)).json<ProjectDetail>()
  return { anna, ivan, owner, info }
}

test('B2-04 B2-06 B1-05: board and filter bookmarks stay personal and respect archival, ownership and deletion', async (t) => {
  const { anna, ivan, owner, info } = await setup(t)
  const board = '/boards/' + info.board_id
  const bookmark = '/favorites/board/' + info.board_id
  assert.equal((await owner.send(bookmark, put)).statusCode, 404)
  const pair = await Promise.all([ivan.send(bookmark, put), ivan.send(bookmark, put)])
  assert.deepEqual(
    pair.map((r) => r.statusCode),
    [204, 204],
  )
  assert.equal((await ivan.send(board)).json().favorite, true)
  assert.equal((await anna.send(board)).json().favorite, false)
  const filter = await ivan.send(
    '/filters',
    post({ name: 'Мои задачи', jql: 'assignee = currentUser()', columns: ['summary'] }),
  )
  assert.equal(filter.statusCode, 201, filter.body)
  const id = filter.json().id
  const star = '/favorites/filter/' + id
  assert.equal((await anna.send(star, put)).statusCode, 404)
  assert.equal((await ivan.send(star, put)).statusCode, 204)
  assert.equal((await ivan.send('/filters/' + id)).json().favorite, true)
  const home = async () => (await ivan.send('/home')).json().favorites
  const mine = await home()
  assert.equal(mine.boards.length, 1)
  assert.equal(mine.boards[0].project_key, 'SHOP')
  assert.equal(mine.boards[0].id, info.board_id)
  assert.deepEqual(mine.filters, [{ id, name: 'Мои задачи' }])
  const other = (await anna.send('/home')).json().favorites
  assert.deepEqual(other.filters, [])
  assert.deepEqual(other.boards, [])
  assert.equal((await anna.send(project + '/archive', { method: 'POST', version: 1 })).statusCode, 200)
  assert.deepEqual((await home()).boards, [])
  assert.equal((await ivan.send(bookmark, put)).statusCode, 409)
  assert.equal((await anna.send(project + '/restore', { method: 'POST', version: 2 })).statusCode, 200)
  assert.deepEqual((await home()).boards, mine.boards)
  assert.equal((await ivan.send(bookmark, { method: 'DELETE' })).statusCode, 204)
  assert.equal((await ivan.send(board)).json().favorite, false)
  assert.equal((await ivan.send('/filters/' + id, { method: 'DELETE', version: 1 })).statusCode, 204)
  assert.deepEqual((await home()).filters, [])
  assert.equal((await ivan.send(star, put)).statusCode, 404)
})

test('B2-04 B1-05 AC-B1-02: recent cards, recommendations and latest discussions recheck issue and comment visibility', async (t) => {
  const { anna, ivan, owner } = await setup(t)
  const group = (await anna.send('/groups', post({ name: 'Участники', user_ids: [smoke.ivan] }))).json()
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Секрет', members: [{ role: 'project_admin' }, { group_id: group.id }] }),
    )
  ).json()
  const create = async (summary: string, secret = false) =>
    (
      await anna.send(
        project + '/issues',
        post({
          type_id: smokeProjects.bug,
          summary,
          ...(secret && { security_level_id: level.id }),
        }),
      )
    ).json()
  const shared = await create('Встреча')
  const restricted = await create('Секретная тема', true)
  const home = async () => (await ivan.send('/home')).json()
  for (const issue of [shared, restricted, shared])
    assert.equal((await ivan.send('/issues/' + issue.id)).statusCode, 200)
  const comments = '/issues/' + restricted.id + '/comments'
  for (const body of ['Закрытые данные', 'Дополнение'])
    assert.equal((await anna.send(comments, post({ visibility: 'SHARED', body }))).statusCode, 201)
  const before = await home()
  assert.deepEqual(
    before.recent_issues.map((item: { id: string }) => item.id),
    [shared.id, restricted.id],
  )
  assert.equal(before.discussions.length, 1)
  assert.equal(before.discussions[0].id, restricted.id)
  assert.doesNotMatch(JSON.stringify(before.discussions), /Закрытые данные|Дополнение/)
  assert.ok(before.recommendations.some((item: { id: string }) => item.id === restricted.id))
  assert.doesNotMatch((await owner.send('/home')).body, /Секретная тема|Встреча/)
  const revoke = await anna.send('/groups/' + group.id, {
    method: 'PATCH',
    version: 1,
    body: { user_ids: [] },
  })
  assert.equal(revoke.statusCode, 200, revoke.body)
  const after = await home()
  assert.deepEqual(after.discussions, [])
  assert.equal(after.recent_issues.length, 1)
  assert.equal(after.recent_issues[0].id, shared.id)
  assert.equal(JSON.stringify(after).includes(restricted.id), false)
  assert.equal(JSON.stringify(after).includes('Секретная тема'), false)
})
