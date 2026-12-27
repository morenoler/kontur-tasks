import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'

const project = '/projects/' + smokeProjects.north
const archive = project + '/archive'
const restore = project + '/restore'
const preview = project + '/archive-impact'
const post = (body: unknown) => ({ method: 'POST' as const, body, key: randomUUID() })
const command = (version: number) => ({ method: 'POST' as const, version, key: randomUUID() })
const put = { method: 'PUT' as const }
const task = { type_id: smokeProjects.bug, summary: 'Запрос на закрытие', assignee_id: smoke.ivan }

async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const owner = await f.login('owner@north.test')
  const info = (await anna.send(project)).json<ProjectDetail>()
  const issue = (await anna.send(project + '/issues', post(task))).json()
  const url = '/issues/' + issue.id
  const board = '/boards/' + info.board_id
  return { ...f, anna, ivan, owner, info, url, issue, board }
}

test('B2-06 B1-05 A3-04: archive blocks writes, removes active projections and preserves direct read-only links; restore activates exactly former active records', async (t) => {
  const { db, anna, ivan, owner, issue, url, board } = await setup(t)
  const old = (await anna.send(project + '/issues', post({ ...task, summary: 'Ранее архивирована' }))).json()
  await withTenant(db, smoke.north, (tx) =>
    tx.updateTable('issues').set({ archived_at: new Date() }).where('id', '=', old.id).execute(),
  )
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Руководители', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const hidden = (
    await anna.send(
      project + '/issues',
      post({ ...task, summary: 'Закрытый бюджет', assignee_id: null, security_level_id: level.id }),
    )
  ).json()
  const favorite = '/favorites/issue/' + issue.id
  await ivan.send(favorite, put)
  await ivan.send('/favorites/project/' + smokeProjects.north, put)
  const comments = url + '/comments'
  const comment = post({ body: 'До архива', visibility: 'SHARED' })
  const original = await ivan.send(comments, comment)
  assert.equal(original.statusCode, 201)
  const count = await anna.send(preview)
  assert.equal(count.statusCode, 200, count.body)
  assert.equal(count.json().visible_issues, 2)
  assert.equal((await ivan.send(preview)).statusCode, 403)
  assert.equal((await owner.send(preview)).statusCode, 404)
  assert.equal((await anna.send(archive, { method: 'POST' })).statusCode, 428)
  assert.equal((await ivan.send(archive, command(1))).statusCode, 403)
  assert.equal((await owner.send(archive, command(1))).statusCode, 404)
  assert.equal((await anna.send(restore, command(1))).statusCode, 409)
  assert.equal((await anna.send(archive, command(9))).statusCode, 412)
  const request = command(1)
  const result = await anna.send(archive, request)
  assert.equal(result.statusCode, 200, result.body)
  const archived = result.json()
  assert.ok(archived.archived_at)
  assert.equal(archived.can_restore, true)
  assert.equal(archived.version, 2)
  assert.deepEqual(archived.permissions, ['project.view'])
  assert.deepEqual((await anna.send(archive, request)).json(), archived)
  assert.equal((await anna.send(archive, command(2))).statusCode, 409)
  const direct = await ivan.send('/projects/by-key/shop')
  assert.equal(direct.statusCode, 200, direct.body)
  assert.equal(direct.json().can_restore, false)
  assert.deepEqual((await ivan.send('/projects')).json().data, [])
  assert.equal((await ivan.send('/projects?archived=true')).json().data[0].id, smokeProjects.north)
  assert.deepEqual((await owner.send('/projects?archived=true')).json().data, [])
  assert.equal((await owner.send('/projects/by-key/SHOP')).statusCode, 404)
  assert.equal((await owner.send(board)).statusCode, 404)
  assert.equal((await ivan.send(board)).json().columns[0].count, 1)
  const listing = (await ivan.send(project + '/archived-issues')).json()
  assert.equal(listing.data.length, 1)
  assert.equal(listing.data[0].key, issue.key)
  const first = (await anna.send(project + '/archived-issues?limit=1')).json()
  assert.ok(first.has_more)
  const second = (await anna.send(project + '/archived-issues?limit=1&cursor=' + first.next_cursor)).json()
  assert.equal(second.data.length, 1)
  assert.notEqual(first.data[0].id, second.data[0].id)
  const item = (await ivan.send(url)).json()
  assert.equal(item.archived_at, archived.archived_at)
  assert.deepEqual(item.permissions, ['project.view'])
  assert.equal((await ivan.send('/issues/' + hidden.id)).statusCode, 404)
  assert.deepEqual((await ivan.send(url + '/transitions')).json().data, [])
  assert.equal((await ivan.send(comments)).json().data[0].body, 'До архива')
  assert.ok((await ivan.send(url + '/history')).json().data.length)
  assert.deepEqual((await ivan.send('/notifications')).json().data, [])
  const home = (await ivan.send('/home')).json()
  assert.deepEqual(home.issues, [])
  assert.deepEqual(home.recent_issues, [])
  assert.deepEqual(home.recommendations, [])
  assert.deepEqual(home.discussions, [])
  assert.deepEqual(home.favorites.projects, [])
  assert.deepEqual(home.favorites.issues, [])
  const search = await ivan.send('/search', {
    ...post({ jql: 'assignee = currentUser()', fields: ['summary'] }),
    noKey: true,
  })
  assert.equal(search.statusCode, 200, search.body)
  assert.deepEqual(search.json().data, [])
  for (const request of [
    ivan.send(url, { method: 'PATCH', body: { summary: 'Скрытая правка' }, version: 1 }),
    ivan.send(comments, comment),
    ivan.send(favorite, put),
    anna.send(project + '/issues', post(task)),
    anna.send(project, { method: 'PATCH', version: 2, body: { name: 'Архив' } }),
  ])
    assert.equal((await request).statusCode, 409)
  assert.equal((await ivan.send(restore, command(2))).statusCode, 403)
  assert.equal((await anna.send(restore, command(1))).statusCode, 412)
  const undo = command(2)
  const back = await anna.send(restore, undo)
  assert.equal(back.statusCode, 200, back.body)
  assert.equal(back.json().archived_at, null)
  assert.equal(back.json().version, 3)
  assert.deepEqual((await anna.send(restore, undo)).json(), back.json())
  assert.equal((await anna.send(archive, request)).statusCode, 409)
  assert.equal((await ivan.send(url)).json().version, 1)
  assert.equal((await ivan.send('/home')).json().favorites.issues.length, 1)
  assert.equal((await ivan.send(project + '/archived-issues')).statusCode, 409)
  assert.equal((await ivan.send(board)).json().columns[0].count, 1)
  assert.deepEqual((await anna.send('/projects?archived=true')).json().data, [])
  assert.ok((await anna.send('/issues/' + old.id)).json().archived_at)
  assert.equal((await anna.send(project + '/issues', post(task))).json().key, 'SHOP-45')
  await withTenant(db, smoke.north, async (tx) => {
    const log = await tx
      .selectFrom('audit_log')
      .select('action')
      .where('target_id', '=', smokeProjects.north)
      .where('outcome', '=', 'SUCCESS')
      .execute()
    assert.equal(log.filter((l) => l.action === 'project.archived').length, 1)
    assert.equal(log.filter((l) => l.action === 'project.restored').length, 1)
  })
})

test('B2-06 A3-03: project archive and issue creation have a consistent lock order, without partial work', async (t) => {
  const { anna, ivan, db } = await setup(t)
  const [created, stopped] = await Promise.all([
    ivan.send(project + '/issues', post(task)),
    anna.send(archive, command(1)),
  ])
  assert.equal(stopped.statusCode, 200, stopped.body)
  assert.ok([201, 409].includes(created.statusCode), created.body)
  const records = await withTenant(db, smoke.north, (tx) => tx.selectFrom('issues').select('id').execute())
  assert.equal(records.length, created.statusCode === 201 ? 2 : 1)
  assert.equal((await anna.send(preview)).json().visible_issues, records.length)
  assert.equal((await ivan.send(project + '/issues', post(task))).statusCode, 409)
})
