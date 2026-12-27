import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page } from '../../packages/contracts/src/client.js'
import type { Member, ProjectDetail } from '../../packages/contracts/src/types.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { apiFixture, smoke } from '../fixtures/api.js'

const accept = '/api/v1/auth/accept-invitation'
const post = (body: unknown) => ({ method: 'POST' as const, body })

test('B1-01 B1-03: reject incompatible invitation roles and require the matching account for acceptance', async (t) => {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const admin = await f.login()
  const email = 'pavel@south.test'
  const project_id = smokeProjects.north
  for (const body of [
    { roles: ['member', 'viewer'] },
    { roles: ['project_admin'] },
    { roles: ['guest', 'member'], project_id },
    { roles: ['admin', 'guest'], project_id },
    { roles: ['customer'], project_id },
  ]) {
    const failure = await admin.send('/invitations', post({ email, ...body }))
    assert.equal(failure.statusCode, 422)
    assert.equal(failure.json().errors[0].field, 'roles')
  }
  await withTenant(f.db, smoke.north, async (tx) => {
    assert.deepEqual(await tx.selectFrom('invitations').select('id').execute(), [])
  })
  const created = await admin.send('/invitations', post({ email, project_id, roles: ['member', 'viewer'] }))
  assert.equal(created.statusCode, 201)
  const token = await f.mailFor(email)
  assert.equal((await f.browser().send(accept, post({ token }))).statusCode, 401)
  const pavel = await f.login(email)
  assert.equal(
    (await pavel.send(accept, post({ token, name: 'Другой', password: randomUUID() }))).statusCode,
    400,
  )
  const joined = await pavel.send(accept, post({ token }))
  assert.equal(joined.statusCode, 200)
  const project = await pavel.send('/projects/' + project_id)
  assert.equal(project.statusCode, 200)
  assert.deepEqual(project.json<ProjectDetail>().permissions, ['project.view', 'issue.watch'])
  assert.equal((await pavel.send(accept, post({ token }))).statusCode, 410)
})

test('B1-01 B1-03: administrator loses invitation authority before signup, so no user or project grant is created', async (t) => {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const sender = await f.login()
  const owner = await f.login('owner@north.test')
  const email = 'expired-inviter@example.test'
  const created = await sender.send(
    '/invitations',
    post({ email, roles: ['member'], project_id: smokeProjects.north }),
  )
  assert.equal(created.statusCode, 201)
  const token = await f.mailFor(email)
  const viewerId = (await owner.send('/members'))
    .json<Page<Member>>()
    .data.find((person) => person.user_id === smoke.elena)!.id
  assert.equal((await sender.send('/members/' + viewerId, { method: 'DELETE', version: 1 })).statusCode, 403)
  const own = sender.me!.tenants[0]!
  const changed = await owner.send('/members/' + own.membership_id, {
    method: 'PATCH',
    version: own.membership_version,
    body: { role: 'member' },
  })
  assert.equal(changed.statusCode, 200)
  const visitor = f.browser()
  assert.equal(
    (await visitor.send(accept, post({ token, name: 'Дарья', password: randomUUID() }))).statusCode,
    410,
  )
  assert.equal(visitor.cookie, '')
  assert.deepEqual(await f.db.selectFrom('users').select('id').where('email', '=', email).execute(), [])
  await withTenant(f.db, smoke.north, async (tx) => {
    const record = await tx
      .selectFrom('invitations')
      .select('accepted_at')
      .where('email', '=', email)
      .executeTakeFirstOrThrow()
    assert.equal(record.accepted_at, null)
    assert.equal((await tx.selectFrom('project_members').select('id').execute()).length, 3)
  })
})

test('B1-01 B1-03: default project membership and member directory paging preserve access boundaries', async (t) => {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const sender = await f.login()
  const email = 'new-project-person@example.test'
  const created = await sender.send(
    '/invitations',
    post({ email, roles: ['member'], project_id: smokeProjects.north }),
  )
  assert.equal(created.statusCode, 201)
  const token = await f.mailFor(email)
  const visitor = f.browser()
  assert.equal(
    (await visitor.send(accept, post({ token, name: 'Яна', password: randomUUID() }))).statusCode,
    200,
  )
  const project = (await visitor.send('/projects/' + smokeProjects.north)).json<ProjectDetail>()
  assert.ok(project.permissions.includes('issue.create'))
  assert.ok(!project.permissions.includes('project.configure'))
  const first = (await visitor.send('/members?limit=1')).json<Page<Member>>()
  assert.equal(first.data.length, 1)
  assert.ok(first.next_cursor)
  const second = await visitor.send('/members?limit=1&cursor=' + encodeURIComponent(first.next_cursor))
  assert.equal(second.statusCode, 200)
  assert.notEqual(first.data[0]!.id, second.json<Page<Member>>().data[0]!.id)
  const nonexistent = await sender.send('/members/' + randomUUID(), {
    method: 'PATCH',
    version: 1,
    body: { state: 'DISABLED' },
  })
  assert.equal(nonexistent.statusCode, 404)
  const reversed = await sender.send('/audit?from=2026-03-10T00:00:00Z&to=2026-03-09T00:00:00Z')
  assert.equal(reversed.statusCode, 422)
})

test('B1-02: disabled identities cannot consume an issued reset token, authenticate, or use local demo access', async (t) => {
  const f = await apiFixture(t, { demo: true })
  const client = f.browser()
  const email = 'anna@north.test'
  const options = '/api/v1/auth/options'
  assert.deepEqual((await client.send(options)).json(), { demo_enabled: true })
  assert.deepEqual((await client.send(options, { ip: '192.0.2.1' })).json(), { demo_enabled: false })
  assert.equal((await client.send('/api/v1/auth/reset-requests', post({ email }))).statusCode, 202)
  const token = await f.mailFor(email)
  const before = await f.db
    .selectFrom('users')
    .select('password_hash')
    .where('id', '=', smoke.anna)
    .executeTakeFirstOrThrow()
  await f.db.updateTable('users').set({ state: 'DISABLED' }).where('id', '=', smoke.anna).execute()
  assert.equal(
    (await client.send('/api/v1/auth/reset', post({ token, password: randomUUID() }))).statusCode,
    410,
  )
  const after = await f.db
    .selectFrom('users')
    .select('password_hash')
    .where('id', '=', smoke.anna)
    .executeTakeFirstOrThrow()
  assert.ok(after.password_hash === before.password_hash)
  assert.equal(
    (await client.send('/api/v1/auth/login', post({ email, password: f.password }))).statusCode,
    401,
  )
  assert.deepEqual((await client.send(options)).json(), { demo_enabled: false })
  assert.equal((await client.send('/api/v1/auth/demo', { method: 'POST' })).statusCode, 404)
  assert.equal(client.cookie, '')
})
