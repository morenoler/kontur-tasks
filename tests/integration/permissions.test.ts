import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'

const project = '/projects/' + smokeProjects.north
const path = project + '/permission-scheme'
const available = '/permissions?project_id=' + smokeProjects.north
const post = (body: unknown) => ({ method: 'POST' as const, body })
const put = (body: unknown, version = 1) => ({ method: 'PUT' as const, body, version, key: randomUUID() })
const empty = { bindings: [], grants: [] }
const task = { type_id: smokeProjects.bug, summary: 'Планирование заказа' }

async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const elena = await f.login('elena@north.test')
  const email = 'oleg@north.test'
  assert.equal((await anna.send('/invitations', post({ email, roles: ['member'] }))).statusCode, 201)
  const oleg = f.browser()
  const token = await f.mailFor(email)
  const joined = await oleg.send(
    '/api/v1/auth/accept-invitation',
    post({ token, name: 'Олег', password: randomUUID() }),
  )
  assert.equal(joined.statusCode, 200)
  const olegId = joined.json().user.id
  const group = (
    await anna.send('/groups', post({ name: 'Снабжение', user_ids: [smoke.ivan, olegId] }))
  ).json()
  const admins = { role: 'project_admin' }
  const team = { group_id: group.id }
  return { ...f, anna, ivan, elena, team, admins, oleg, olegId }
}

test('B1-04 B1-05 A3-04: delegated roles add rights without permanent direct membership, DENY wins on every surface', async (t) => {
  const { anna, ivan, elena, login, team, admins, oleg, olegId } = await setup(t)
  const before = await anna.send(path)
  assert.equal(before.statusCode, 200, before.body)
  assert.deepEqual(before.json(), { ...empty, version: 1, project_id: smokeProjects.north })
  assert.equal((await oleg.send(project)).statusCode, 404)
  assert.equal((await ivan.send(path)).statusCode, 403)
  assert.equal((await elena.send(path, put(empty))).statusCode, 403)
  const input = {
    bindings: [
      { role: 'member', subject: team },
      { role: 'viewer', subject: { user_id: olegId } },
    ],
    grants: [
      { subject: { role: 'viewer' }, action: 'issue.edit', effect: 'ALLOW' },
      { subject: { role: 'member' }, action: 'issue.edit', effect: 'ALLOW' },
      { subject: team, action: 'issue.edit', effect: 'DENY' },
      { subject: { user_id: smoke.ivan }, action: 'board.manage', effect: 'ALLOW' },
      { subject: { user_id: smoke.owner }, action: 'project.view', effect: 'ALLOW' },
    ],
  }
  const command = put(input)
  const changed = await anna.send(path, command)
  assert.equal(changed.statusCode, 200, changed.body)
  assert.equal(changed.json().version, 2)
  assert.deepEqual((await anna.send(path, command)).json(), changed.json())
  assert.deepEqual((await anna.send(path)).json(), changed.json())
  assert.equal((await anna.send(path, put(empty))).statusCode, 412)
  const result = (await anna.send(project)).json<ProjectDetail & { direct_members: { id: string }[] }>()
  assert.equal(result.members.filter((x) => x.id === smoke.ivan).length, 1)
  assert.equal(result.members.find((x) => x.id === olegId)?.role, 'member')
  assert.ok(!result.direct_members.some((x) => x.id === olegId))
  assert.equal((await oleg.send(project)).json().direct_members, undefined)
  const owner = await login('owner@north.test')
  assert.equal((await owner.send(project)).statusCode, 404)
  const rights = (await ivan.send(available)).json().permissions
  assert.ok(rights.includes('board.manage'))
  assert.ok(!rights.includes('issue.edit'))
  assert.deepEqual((await anna.send(available + '&user_id=' + smoke.ivan)).json().permissions, rights)
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Расчёты', members: [admins, { role: 'viewer' }] }),
    )
  ).json()
  const restricted = (
    await anna.send(project + '/issues', post({ ...task, security_level_id: level.id }))
  ).json()
  const url = '/issues/' + restricted.id
  assert.equal((await oleg.send(url)).statusCode, 200)
  assert.equal((await ivan.send(url)).statusCode, 404)
  const created = await oleg.send(project + '/issues', post({ ...task, assignee_id: smoke.ivan }))
  assert.equal(created.statusCode, 201, created.body)
  const open = '/issues/' + created.json().id
  const edit = { method: 'PATCH' as const, body: { summary: 'Новая версия' }, version: 1 }
  assert.equal((await ivan.send(open, edit)).statusCode, 403)
  assert.equal((await oleg.send(open, edit)).statusCode, 403)
  assert.equal((await elena.send(open, edit)).statusCode, 200)
  const deny = { subject: team, action: 'project.view', effect: 'DENY' }
  const next = await anna.send(path, put({ ...input, grants: [...input.grants, deny] }, 2))
  assert.equal(next.statusCode, 200, next.body)
  for (const api of [ivan, oleg]) {
    assert.equal((await api.send(project)).statusCode, 404)
    assert.equal((await api.send(open)).statusCode, 404)
    assert.equal((await api.send('/boards/' + result.board_id)).statusCode, 404)
    assert.deepEqual((await api.send('/projects')).json().data, [])
    assert.deepEqual((await api.send('/home')).json().issues, [])
    assert.deepEqual((await api.send('/notifications')).json().data, [])
  }
  assert.equal((await anna.send(path, command)).statusCode, 409)
  assert.deepEqual((await anna.send(available + '&user_id=' + smoke.ivan)).json().permissions, [])
  const rollback = await anna.send(path, put(empty, 3))
  assert.equal(rollback.statusCode, 200)
  assert.equal((await oleg.send(project)).statusCode, 404)
  assert.equal((await ivan.send(project)).statusCode, 200)
  assert.equal((await elena.send(open, { ...edit, version: 2 })).statusCode, 403)
  assert.equal((await anna.send(path + '?version=2')).json().version, 2)
  assert.deepEqual((await anna.send(path + '?version=2')).json(), changed.json())
  assert.equal((await anna.send(path + '?version=7')).statusCode, 404)
  assert.deepEqual((await anna.send(path + '?version=1')).json(), before.json())
})

test('B1-04 A2-04: invalid delegation, shadow rights and loss of the last project administrator roll back the whole revision', async (t) => {
  const { anna, team, admins, db } = await setup(t)
  const allow = { subject: team, action: 'issue.edit', effect: 'ALLOW' }
  const binding = { role: 'member', subject: team }
  for (const bindings of [
    [binding, binding],
    [{ role: 'guest', subject: team }],
    [{ role: 'viewer', subject: admins }],
    [{ role: 'member', subject: { user_id: smoke.pavel } }],
    [{ role: 'member', subject: { group_id: randomUUID() } }],
    [{ role: 'project_admin', subject: { ...team, user_id: smoke.owner } }],
  ]) {
    assert.equal((await anna.send(path, put({ ...empty, bindings }))).statusCode, 422)
  }
  for (const grants of [
    [allow, allow],
    [{ ...allow, action: 'bulk.use' }],
    [{ ...allow, action: 'org.set_owner' }],
    [{ ...allow, subject: { user_id: smoke.pavel } }],
    [{ ...allow, subject: { group_id: randomUUID() } }],
    [{ ...allow, effect: 'YES' }],
  ]) {
    assert.equal((await anna.send(path, put({ ...empty, grants }))).statusCode, 422)
  }
  for (const action of ['project.configure', 'project.view']) {
    const rejected = await anna.send(
      path,
      put({ ...empty, grants: [{ action, subject: admins, effect: 'DENY' }] }),
    )
    assert.equal(rejected.statusCode, 409, rejected.body)
    assert.equal((await anna.send(path)).json().version, 1)
  }
  const accepted = await anna.send(
    path,
    put({ ...empty, grants: [{ subject: team, action: 'project.view', effect: 'DENY' }] }),
  )
  assert.equal(accepted.statusCode, 200, accepted.body)
  const blocked = await anna.send('/groups/' + team.group_id, {
    method: 'PATCH',
    body: { user_ids: [smoke.anna] },
    version: 1,
  })
  assert.equal(blocked.statusCode, 409)
  assert.equal((await anna.send(project)).statusCode, 200)
  assert.equal((await anna.send('/groups/' + team.group_id)).json().version, 1)
  const transfer = await anna.send(
    project + '/members',
    put({ members: [{ user_id: smoke.ivan, role: 'project_admin' }] }),
  )
  assert.equal(transfer.statusCode, 409, transfer.body)
  await withTenant(db, smoke.north, async (tx) => {
    const audit = await tx
      .selectFrom('audit_log')
      .select(['outcome', 'changes'])
      .where('target_type', '=', 'permission')
      .execute()
    assert.ok(audit.some((row) => row.outcome === 'SUCCESS'))
    assert.ok(audit.some((row) => row.outcome === 'ERROR'))
    assert.ok(!JSON.stringify(audit).includes('Снабжение'))
  })
})

test('B1-04 B1-03: guests never inherit an internal role or privileged actions, a deny can remove shared comments', async (t) => {
  const { anna, db, oleg: guest, olegId } = await setup(t)
  await withTenant(db, smoke.north, (tx) =>
    tx.updateTable('memberships').set({ role: 'guest' }).where('user_id', '=', olegId).execute(),
  )
  const members = [
    { user_id: smoke.anna, role: 'project_admin' },
    { user_id: olegId, role: 'guest' },
  ]
  assert.equal((await anna.send(project + '/members', put({ members }))).statusCode, 200)
  const subject = { user_id: olegId }
  const body = { bindings: [{ role: 'member', subject }], grants: [] }
  assert.equal((await anna.send(path, put(body))).statusCode, 422)
  const grants = ['project.configure', 'issue.edit', 'comment.internal'].map((action) => ({
    subject,
    action,
    effect: 'ALLOW',
  }))
  const linked = await anna.send(
    path,
    put({
      bindings: [],
      grants: [...grants, { subject: { role: 'guest' }, action: 'comment.shared', effect: 'DENY' }],
    }),
  )
  assert.equal(linked.statusCode, 200, linked.body)
  assert.deepEqual((await guest.send(project)).json().permissions, ['project.view'])
  assert.equal((await guest.send(project + '/issues', post(task))).statusCode, 403)
  assert.equal((await guest.send(path)).statusCode, 403)
})
