import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { apiFixture, smoke } from '../fixtures/api.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import { asMember } from '../../packages/domain/src/context.js'
import { beginSignals, readSignals } from '../../packages/domain/src/signals.js'

const post = (body: unknown) => ({ method: 'POST' as const, body, key: randomUUID() })
const patch = (body: unknown, version = 1) => ({ method: 'PATCH' as const, body, version, key: randomUUID() })
const project = '/projects/' + smokeProjects.north
const levels = project + '/security-levels'
const issues = project + '/issues'
const groupName = 'Юристы'
const levelName = 'Договоры'
const input = { name: groupName, user_ids: [smoke.ivan] }
const task = { type_id: smokeProjects.bug, summary: 'Правки к договору', description: 'Закрытые условия' }
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const elena = await f.login('elena@north.test')
  const request = post(input)
  const created = await anna.send('/groups', request)
  assert.equal(created.statusCode, 201, created.body)
  const group = created.json()
  assert.deepEqual((await anna.send('/groups', request)).json(), group)
  const members = [{ role: 'project_admin' }, { group_id: group.id }]
  const added = await anna.send(levels, post({ name: levelName, members }))
  assert.equal(added.statusCode, 201, added.body)
  const level = added.json()
  const detail = (await anna.send(project)).json<ProjectDetail>()
  return {
    ...f,
    anna,
    ivan,
    elena,
    group,
    level,
    detail,
    members,
    restricted: { ...task, security_level_id: level.id },
  }
}

test('B1-04 B1-05 AC-B1-02 A3-06 W1-04: revoking group membership removes the parent and inherited subtask from all read models', async (t) => {
  const { anna, ivan, elena, db, login, config, detail, group, level, restricted } = await setup(t)
  const owner = await login('owner@north.test')
  const created = await anna.send(issues, post({ ...restricted, assignee_id: smoke.ivan }))
  assert.equal(created.statusCode, 201, created.body)
  const issue = created.json()
  assert.equal(issue.security_level.name, levelName)
  assert.equal((await anna.send('/security-levels/' + level.id, patch({ active: false }))).statusCode, 409)
  assert.equal((await ivan.send(project + '/available-levels')).statusCode, 403)
  assert.equal((await ivan.send(project + '/access-groups')).statusCode, 403)
  assert.deepEqual((await anna.send(project + '/access-groups')).json().data, [
    { id: group.id, name: groupName },
  ])
  assert.equal((await anna.send('/security-levels/' + randomUUID())).statusCode, 404)
  const url = '/issues/' + issue.id
  const sub = {
    type_id: detail.types.find((i) => i.level === -1)!.id,
    parent_id: issue.id,
    summary: 'Вложенная запись',
  }
  assert.equal((await anna.send(issues, post({ ...sub, security_level_id: null }))).statusCode, 422)
  const child = (await anna.send(issues, post(sub))).json()
  assert.equal(child.security_level_id, level.id)
  assert.equal((await anna.send('/issues/' + child.id, patch({ security_level_id: null }))).statusCode, 422)
  for (const actor of [owner, elena]) {
    for (const record of [issue, child]) {
      const denied = await actor.send('/issues/' + record.id)
      assert.equal(denied.statusCode, 404)
      assert.equal(denied.body.includes(record.summary), false)
    }
  }
  const readBoard = async () => (await ivan.send('/boards/' + detail.board_id)).json().columns[0].count
  assert.equal(await readBoard(), 2)
  const search = (cursor?: string) =>
    ivan.send('/search', {
      ...post({ jql: 'project = SHOP', fields: ['summary'], limit: 1, cursor }),
      noKey: true,
    })
  const first = (await search()).json()
  assert.equal(first.has_more, true)
  const before = await asMember(
    db,
    { tenant_id: smoke.north, user_id: smoke.ivan, trace_id: randomUUID() },
    (tx, ctx) => beginSignals(tx, ctx, config.SESSION_SECRET),
  )
  const comment = post({ body: 'Обсудим завтра', visibility: 'SHARED' })
  assert.equal((await ivan.send(url + '/comments', comment)).statusCode, 201)
  assert.equal((await ivan.send('/notifications')).json().data.length, 1)
  const change = patch({ user_ids: [] })
  const removed = await anna.send('/groups/' + group.id, change)
  assert.equal(removed.statusCode, 200, removed.body)
  assert.equal(removed.json().version, 2)
  assert.deepEqual((await anna.send('/groups/' + group.id, change)).json(), removed.json())
  assert.equal((await ivan.send(url + '/comments', comment)).statusCode, 404)
  for (const endpoint of [
    url,
    url + '/comments',
    url + '/history',
    url + '/transitions',
    '/issues/by-key/' + child.key,
  ])
    assert.equal((await ivan.send(endpoint)).statusCode, 404, endpoint)
  assert.equal((await search(first.next_cursor)).statusCode, 409)
  assert.deepEqual((await search()).json().data, [])
  assert.deepEqual((await ivan.send('/notifications')).json().data, [])
  assert.deepEqual((await ivan.send('/home')).json().issues, [])
  assert.equal(await readBoard(), 0)
  const signals = await asMember(
    db,
    { tenant_id: smoke.north, user_id: smoke.ivan, trace_id: randomUUID() },
    (tx, ctx) => readSignals(tx, ctx, before.position),
  )
  assert.equal(signals.messages.length, 1)
  assert.equal(signals.messages[0]?.signal.type, 'access_changed')
  assert.ok(!JSON.stringify(signals).includes(issue.id))
  const hidden = await anna.send(
    url + '/comments',
    post({ body: '@[Иван](user:' + smoke.ivan + ')', visibility: 'SHARED' }),
  )
  assert.equal(hidden.statusCode, 201)
  await withTenant(db, smoke.north, async (tx) => {
    const notifications = await tx
      .selectFrom('notifications')
      .select('id')
      .where('issue_id', '=', issue.id)
      .execute()
    assert.equal(notifications.length, 1)
  })
  const restored = await anna.send('/groups/' + group.id, patch({ user_ids: [smoke.ivan] }, 2))
  assert.equal(restored.statusCode, 200)
  assert.equal((await ivan.send(url)).statusCode, 200)
  assert.equal(await readBoard(), 2)
})

test('B1-05 W1-01 W1-04: invalid, cross-project or inaccessible levels fail atomically and assignment cannot confer visibility', async (t) => {
  const { anna, ivan, elena, level, restricted, detail } = await setup(t)
  assert.equal((await ivan.send(issues, post(restricted))).statusCode, 403)
  assert.equal((await anna.send(issues, post({ ...task, security_level_id: randomUUID() }))).statusCode, 422)
  assert.equal((await anna.send(issues, post({ ...restricted, assignee_id: smoke.elena }))).statusCode, 422)
  const other = (
    await anna.send('/projects', post({ key: 'NEW', name: 'Другой', template: 'STANDARD', kind: 'SOFTWARE' }))
  ).json()
  assert.equal((await anna.send('/projects/' + other.id + '/issues', post(restricted))).statusCode, 422)
  const privateLevel = (
    await anna.send(levels, post({ name: 'Только Иван', members: [{ user_id: smoke.ivan }] }))
  ).json()
  assert.equal(
    (await anna.send(issues, post({ ...task, security_level_id: privateLevel.id }))).statusCode,
    422,
  )
  assert.deepEqual((await anna.send(project + '/available-levels')).json().data, [
    { id: level.id, name: levelName },
  ])
  const solo = (await anna.send(levels, post({ name: 'Анна', members: [{ user_id: smoke.anna }] }))).json()
  const assigned = await anna.send(
    issues,
    post({ ...task, security_level_id: solo.id, assignee_id: smoke.ivan }),
  )
  assert.equal(assigned.statusCode, 422)
  assert.equal(assigned.json().errors[0].code, 'NOT_ASSIGNABLE')
  const open = (await anna.send(issues, post({ ...task, assignee_id: smoke.ivan }))).json()
  assert.equal(open.key, 'SHOP-42')
  const url = '/issues/' + open.id
  assert.equal((await ivan.send(url, patch({ security_level_id: level.id }))).statusCode, 403)
  const target = await anna.send(url, patch({ security_level_id: level.id }))
  assert.equal(target.statusCode, 200, target.body)
  assert.equal((await elena.send(url)).statusCode, 404)
  const sub = post({
    summary: 'Этап работ',
    parent_id: open.id,
    type_id: detail.types.find((t) => t.level === -1)!.id,
    assignee_id: smoke.elena,
  })
  assert.equal((await anna.send(issues, sub)).statusCode, 422)
  const updated = await anna.send(url, patch({ security_level_id: null }, 2))
  assert.equal(updated.statusCode, 200, updated.body)
  assert.equal((await elena.send(url)).json().security_level, null)
  assert.equal((await anna.send('/security-levels/' + level.id, patch({ active: false }))).statusCode, 200)
  assert.equal((await anna.send(issues, post(restricted))).statusCode, 422)
})

test('B1-04 B1-05 X3-01: group and level administration checks subjects, conflicts, tenant scope, audit and pagination', async (t) => {
  const { anna, ivan, group, level, members, db } = await setup(t)
  assert.equal((await ivan.send('/groups')).statusCode, 403)
  assert.equal((await ivan.send(levels, post({ name: 'Уровень', members }))).statusCode, 403)
  for (const body of [
    { ...input, name: '  юРИСтЫ ' },
    { ...input, name: groupName },
  ])
    assert.equal((await anna.send('/groups', post(body))).statusCode, 409)
  for (const user_ids of [[smoke.ivan, smoke.ivan], [smoke.pavel], [randomUUID()]])
    assert.equal((await anna.send('/groups', post({ name: 'Новые', user_ids }))).statusCode, 422)
  const second = (await anna.send('/groups', post({ name: 'Дизайн', user_ids: [] }))).json()
  const list = (await anna.send('/groups?limit=1')).json()
  assert.equal(list.has_more, true)
  const next = (await anna.send('/groups?limit=1&cursor=' + list.next_cursor)).json()
  assert.deepEqual([list.data[0].id, next.data[0].id].sort(), [group.id, second.id].sort())
  assert.deepEqual((await anna.send('/groups/' + group.id)).json(), group)
  assert.equal((await anna.send('/groups/' + randomUUID(), patch({ name: 'Нет' }))).statusCode, 404)
  assert.equal((await anna.send('/groups/' + second.id, patch({ name: 'Новый дизайн' }))).statusCode, 200)
  assert.equal((await anna.send('/groups/' + second.id, patch({ active: false }))).statusCode, 412)
  const disabled = await anna.send('/groups/' + second.id, patch({ active: false }, 2))
  assert.equal(disabled.statusCode, 200)
  assert.equal(
    (await anna.send(levels, post({ name: 'Нет доступа', members: [{ group_id: second.id }] }))).statusCode,
    422,
  )
  const hidden = await anna.send(project + '/access-groups')
  assert.deepEqual(hidden.json().data, [{ id: group.id, name: groupName }])
  for (const subjects of [
    [],
    [{}],
    [{ role: 'member', user_id: smoke.ivan }],
    [...members, ...members],
    [{ user_id: smoke.pavel }],
    [{ group_id: randomUUID() }],
  ])
    assert.equal((await anna.send(levels, post({ name: 'Новый', members: subjects }))).statusCode, 422)
  assert.equal((await anna.send(levels, post({ name: levelName, members }))).statusCode, 409)
  const path = '/security-levels/' + level.id
  assert.deepEqual((await anna.send(path)).json(), level)
  assert.equal((await anna.send(levels)).json().data[0].id, level.id)
  const v2 = await anna.send(path, patch({ members: [{ user_id: smoke.anna }] }))
  assert.equal(v2.statusCode, 200)
  assert.equal(v2.json().version, 2)
  assert.equal((await anna.send(path, patch({ name: 'Не сохранилось' }))).statusCode, 412)
  await withTenant(db, smoke.north, async (tx) => {
    const logs = await tx
      .selectFrom('audit_log')
      .selectAll()
      .where('target_id', 'in', [level.id, group.id, second.id])
      .execute()
    assert.ok(logs.some((row) => row.outcome === 'DENIED' || row.outcome === 'ERROR'))
    assert.ok(logs.some((row) => row.outcome === 'SUCCESS'))
    assert.ok(!JSON.stringify(logs).includes(groupName))
  })
})

test('B1-05 AC-W1-04 A2-03 A3-03: active groups, level edits and parent changes are immediate, isolated and versioned', async (t) => {
  const { anna, ivan, elena, group, level, detail, restricted, db } = await setup(t)
  const root = (await anna.send(issues, post(restricted))).json()
  const other = (await anna.send(issues, post(task))).json()
  const child = (
    await anna.send(
      issues,
      post({
        type_id: detail.types.find((i) => i.level === -1)!.id,
        summary: 'Подзадача',
        parent_id: root.id,
      }),
    )
  ).json()
  const path = '/issues/' + child.id
  const groupPath = '/groups/' + group.id
  assert.equal((await ivan.send(path)).statusCode, 200)
  assert.equal((await elena.send(path)).statusCode, 404)
  assert.equal((await anna.send(groupPath, patch({ active: false }))).statusCode, 200)
  assert.equal((await ivan.send(path)).statusCode, 404)
  assert.equal((await anna.send(path, patch({ assignee_id: smoke.ivan }))).statusCode, 422)
  const bind = await anna.send(path, patch({ parent_id: other.id }))
  assert.equal(bind.statusCode, 200)
  assert.equal(bind.json().security_level_id, null)
  const visibleInSearch = async () => {
    const res = await elena.send('/search', {
      ...post({ jql: 'project = SHOP', fields: ['summary'] }),
      noKey: true,
    })
    assert.equal(res.statusCode, 200, res.body)
    return res.json().data.some((item: { id: string }) => item.id === child.id)
  }
  assert.equal(await visibleInSearch(), true)
  assert.equal((await elena.send(path)).statusCode, 200)
  assert.equal(
    (await anna.send('/issues/' + other.id, patch({ security_level_id: level.id }))).statusCode,
    200,
  )
  assert.equal((await ivan.send(path)).statusCode, 404)
  assert.equal(await visibleInSearch(), false)
  await withTenant(db, smoke.north, async (tx) => {
    const row = await tx
      .selectFrom('issues')
      .select('security_level_id')
      .where('id', '=', child.id)
      .executeTakeFirstOrThrow()
    assert.equal(row.security_level_id, null)
  })
  await assert.rejects(
    withTenant(db, smoke.north, (tx) =>
      tx.updateTable('issues').set({ security_level_id: level.id }).where('id', '=', child.id).execute(),
    ),
    { code: '23514' },
  )
  const levelPath = '/security-levels/' + level.id
  const changes = await Promise.all(
    [0, 1].map((i) =>
      anna.send(
        levelPath,
        patch({ name: levelName + i, members: [{ role: 'project_admin' }, { user_id: smoke.elena }] }),
      ),
    ),
  )
  assert.equal(changes.filter((c) => c.statusCode === 200).length, 1)
  assert.ok(changes.some((c) => [409, 412].includes(c.statusCode)))
  assert.equal((await elena.send(path)).statusCode, 200)
  assert.equal((await ivan.send(path)).statusCode, 404)
  assert.equal((await anna.send(levelPath)).json().version, 2)
})

test('W2-05 B1-05 A3-04: withdrawing issue access hides time notes and blocks replay of an earlier write', async (t) => {
  const { anna, ivan, restricted, group } = await setup(t)
  const task = await anna.send(issues, post(restricted))
  const path = '/issues/' + task.json().id + '/worklogs'
  const cmd = {
    ...post({
      seconds: 600,
      note: 'Закрытые детали',
      started_at: new Date().toISOString(),
      remaining_mode: 'KEEP',
    }),
    version: 1,
  }
  const saved = await ivan.send(path, cmd)
  assert.equal(saved.statusCode, 201, saved.body)
  assert.equal((await ivan.send(path)).json().data[0].note, 'Закрытые детали')
  assert.equal((await anna.send('/groups/' + group.id, patch({ user_ids: [] }))).statusCode, 200)
  assert.equal((await ivan.send(path)).statusCode, 404)
  assert.equal((await ivan.send(path, cmd)).statusCode, 404)
  assert.equal(
    (await ivan.send('/worklogs/' + saved.json().id, patch({ seconds: 1, remaining_mode: 'AUTO' })))
      .statusCode,
    404,
  )
})
