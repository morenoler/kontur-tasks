import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke } from '../fixtures/api.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { asMember } from '../../packages/domain/src/context.js'
import { createProject } from '../../packages/domain/src/projects.js'
const effective = '/organization/permissions'
const rules = '/organization/grants'
const put = (grants: unknown[], version = 1) => ({
  method: 'PUT' as const,
  version,
  key: randomUUID(),
  body: { grants },
})
const create = {
  method: 'POST' as const,
  key: randomUUID(),
  body: { name: 'Новая команда', key: 'LOCAL', kind: 'SOFTWARE' as const, template: 'STANDARD' as const },
}

test('B1-04 B2-01 A3-04: organization delegation, explicit deny, local project creation, independent bulk rights and replay', async (t) => {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test'),
    elena = await f.login('elena@north.test')
  const self = async (user: typeof ivan) => (await user.send(effective)).json().permissions
  assert.deepEqual(await self(anna), ['project.create'])
  assert.deepEqual(await self(ivan), [])
  assert.equal((await ivan.send('/projects', create)).statusCode, 403)
  assert.equal((await ivan.send(rules)).statusCode, 403)
  assert.equal((await ivan.send(rules, put([]))).statusCode, 403)
  const base = await anna.send(rules)
  assert.deepEqual(base.json(), { version: 1, grants: [] })
  const { id } = (
    await anna.send('/groups', {
      method: 'POST',
      body: { name: 'Организаторы', user_ids: [smoke.ivan, smoke.elena] },
    })
  ).json()
  const project = { action: 'project.create', subject: { group_id: id }, effect: 'ALLOW' }
  const bulk = { action: 'bulk.use', subject: { group_id: id }, effect: 'ALLOW' }
  const command = put([project, bulk, { ...project, subject: { user_id: smoke.elena }, effect: 'DENY' }])
  const changed = await anna.send(rules, command)
  assert.equal(changed.statusCode, 200, changed.body)
  assert.equal(changed.json().version, 2)
  assert.deepEqual((await anna.send(rules, command)).json(), changed.json())
  assert.equal((await anna.send(rules, put([]))).statusCode, 412)
  assert.deepEqual(await self(ivan), ['project.create', 'bulk.use'])
  assert.deepEqual(await self(elena), ['bulk.use'])
  assert.equal((await elena.send('/projects', create)).statusCode, 403)
  const newProject = await ivan.send('/projects', create)
  assert.equal(newProject.statusCode, 201, newProject.body)
  assert.equal(newProject.json().management_mode, 'TEAM')
  assert.ok(newProject.json().permissions.includes('project.configure'))
  assert.deepEqual((await ivan.send('/projects', create)).json(), newProject.json())
  assert.ok(
    !(await ivan.send('/permissions?project_id=' + smokeProjects.north))
      .json()
      .permissions.includes('bulk.use'),
  )
  assert.equal((await elena.send('/projects/' + newProject.json().id)).statusCode, 404)
  assert.equal(
    (await anna.send('/groups/' + id, { method: 'PATCH', version: 1, body: { active: false } })).statusCode,
    200,
  )
  assert.deepEqual(await self(ivan), [])
  assert.equal((await ivan.send('/projects', create)).statusCode, 403)
  await assert.rejects(
    asMember(f.db, { user_id: smoke.ivan, tenant_id: smoke.north, trace_id: randomUUID() }, (tx, ctx) =>
      createProject(tx, ctx, { ...create.body, key: 'NEW' }),
    ),
    { code: 'FORBIDDEN' },
  )
  assert.equal((await ivan.send('/projects/' + newProject.json().id)).statusCode, 200)
  assert.equal((await anna.send(rules, put([bulk], 2))).statusCode, 422)
  assert.equal((await anna.send(rules, put([], 2))).statusCode, 200)
  assert.deepEqual((await anna.send(rules + '?version=2')).json(), changed.json())
  assert.deepEqual((await anna.send(rules + '?version=1')).json(), base.json())
  assert.equal((await anna.send(rules + '?version=9')).statusCode, 404)
})

test('B1-04 X3-01: membership restrictions and tenant boundaries also apply to organization-level grants', async (t) => {
  const { db, login } = await apiFixture(t)
  const anna = await login(),
    ivan = await login('ivan@north.test')
  const entry = { action: 'bulk.use', effect: 'ALLOW', subject: { user_id: smoke.ivan } }
  for (const grants of [
    [entry, entry],
    [{ ...entry, action: 'issue.edit' }],
    [{ ...entry, subject: { role: 'viewer' } }],
    [{ ...entry, subject: { user_id: smoke.pavel } }],
    [{ ...entry, subject: { user_id: randomUUID() } }],
  ]) {
    assert.equal((await anna.send(rules, put(grants))).statusCode, 422)
  }
  assert.equal((await anna.send(rules, put([entry]))).statusCode, 200)
  assert.deepEqual((await ivan.send(effective)).json(), { permissions: ['bulk.use'] })
  await withTenant(db, smoke.north, async (tx) => {
    await tx.updateTable('memberships').set({ role: 'guest' }).where('user_id', '=', smoke.ivan).execute()
  })
  assert.deepEqual((await ivan.send(effective)).json(), { permissions: [] })
  assert.equal((await anna.send(rules, put([entry], 2))).statusCode, 422)
  const other = await login('owner@north.test')
  other.tenant = smoke.south
  assert.deepEqual((await other.send(rules)).json(), { version: 1, grants: [] })
})
