import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { Project, ProjectDetail, AuditEntry } from '../../packages/contracts/src/types.js'
import type { Page } from '../../packages/contracts/src/client.js'

const project = { name: 'Магазин', key: 'SHOP', kind: 'SOFTWARE', template: 'STANDARD' }
const create = { method: 'POST' as const, body: project }
test('B2-01 AC-B2-01 B2-06: one SHOP created through concurrent requests, independent tenant, stable config and favorites', async (t) => {
  const f = await apiFixture(t)
  const anna = await f.login()
  const results = await Promise.all([anna.send('/projects', create), anna.send('/projects', create)])
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 409])
  const winner = results.find((r) => r.statusCode === 201)!
  const data = winner.json<ProjectDetail>()
  assert.equal(results.find((r) => r.statusCode === 409)!.json().code, 'PROJECT_KEY_TAKEN')
  assert.equal(winner.headers.location, '/api/v1/tenants/' + smoke.north + '/projects/' + data.id)
  assert.equal(winner.headers.etag, '"1"')
  assert.deepEqual(
    data.statuses.map((s) => s.code),
    ['TODO', 'DOING', 'REVIEW', 'DONE'],
  )
  assert.deepEqual(
    data.statuses.map((s) => s.category),
    ['TODO', 'IN_PROGRESS', 'IN_PROGRESS', 'DONE'],
  )
  assert.equal(data.types.length, 5)
  assert.ok(data.permissions.includes('project.configure'))
  assert.ok(data.board_id)
  const base = '/projects/' + data.id
  assert.deepEqual((await anna.send(base)).json(), data)
  assert.equal((await anna.send('/favorites/project/' + data.id, { method: 'PUT' })).statusCode, 204)
  assert.equal((await anna.send(base)).json<ProjectDetail>().favorite, true)
  assert.equal((await anna.send('/favorites/project/' + data.id, { method: 'DELETE' })).statusCode, 204)
  assert.equal((await anna.send(base)).json<ProjectDetail>().favorite, false)
  const edited = await anna.send(base, { method: 'PATCH', version: 1, body: { name: 'Продажи' } })
  assert.equal(edited.statusCode, 200)
  assert.equal(edited.headers.etag, '"2"')
  assert.equal((await anna.send(base, { method: 'PATCH', version: 2, body: { key: 'AAA' } })).statusCode, 422)
  const south = await f.login('owner@north.test')
  assert.equal((await south.send(base)).statusCode, 404)
  assert.deepEqual((await south.send('/projects')).json<Page<Project>>().data, [])
  south.tenant = smoke.south
  const another = await south.send('/projects', create)
  assert.equal(another.statusCode, 201)
  assert.notEqual(another.json().id, data.id)
  await withTenant(f.db, smoke.north, async (tx) => {
    assert.equal((await tx.selectFrom('projects').select('id').execute()).length, 1)
    assert.equal((await tx.selectFrom('boards').select('id').execute()).length, 1)
    assert.equal((await tx.selectFrom('recent_items').select('id').execute()).length, 1)
    assert.equal((await tx.selectFrom('transitions').select('id').execute()).length, 6)
  })
})

test('X3-01 B1-03 AC-B1-01: rejected administration is audited after rollback without secrets or hidden content', async (t) => {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const member = await f.login('ivan@north.test')
  const viewer = await f.login('elena@north.test')
  const coord = await f.login()
  const base = '/projects/' + smokeProjects.north
  const read = await viewer.send(base)
  assert.equal(read.statusCode, 200)
  assert.ok(!read.json<ProjectDetail>().permissions.includes('issue.edit'))
  const reason = await viewer.send(base, {
    method: 'PATCH',
    version: 1,
    body: { name: 'sensitive test data' },
  })
  assert.equal(reason.statusCode, 403)
  const memberDenied = await member.send('/projects', { method: 'POST', body: { ...project, key: 'DEMO' } })
  assert.equal(memberDenied.statusCode, 403)
  const stale = await coord.send(base, { method: 'PATCH', version: 6, body: { name: 'sensitive test data' } })
  assert.equal(stale.statusCode, 412)
  const badTime = await coord.send('/audit?from=2028-01-01T10:00:00Z&to=2027-01-01T00:00:00Z')
  assert.equal(badTime.statusCode, 422)
  const audit = (
    await coord.send(
      '/audit?actor_id=' +
        smoke.elena +
        '&action=project.edit.failed&target_type=project&target_id=' +
        smokeProjects.north,
    )
  ).json<Page<AuditEntry>>()
  assert.equal(audit.data.length, 1)
  assert.equal(audit.data[0]?.outcome, 'DENIED')
  assert.equal(audit.data[0]?.trace_id, reason.headers['x-request-id'])
  const allErrors = (await coord.send('/audit?action=project.edit.failed')).json<Page<AuditEntry>>()
  assert.equal(allErrors.data.length, 2)
  assert.doesNotMatch(JSON.stringify(allErrors), /sensitive|secret|password|token/i)
  assert.equal((await coord.send(base)).json<Project>().name, 'SHOP')
  assert.equal((await viewer.send('/audit')).statusCode, 403)
  const permissions = await coord.send(
    '/permissions?project_id=' + smokeProjects.north + '&user_id=' + smoke.elena,
  )
  assert.equal(permissions.statusCode, 200)
  assert.ok(!permissions.json().permissions.includes('issue.edit'))
  assert.equal(
    (await member.send('/permissions?project_id=' + smokeProjects.north + '&user_id=' + smoke.anna))
      .statusCode,
    403,
  )
  const owner = await f.login('owner@north.test')
  const last = owner.me!.tenants.find((tenant) => tenant.id === smoke.north)!
  assert.equal(
    (
      await owner.send('/members/' + last.membership_id, {
        method: 'DELETE',
        version: last.membership_version,
      })
    ).json().code,
    'LAST_OWNER',
  )
})

test('B1-03 B2-06 X3-01: preflight, apply, revoke and block a stale replay of a removed reader', async (t) => {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const base = '/projects/' + smokeProjects.north
  const bookmark = { method: 'PUT' as const, key: randomUUID() }
  const target = '/favorites/project/' + smokeProjects.north
  assert.equal((await ivan.send(target, bookmark)).statusCode, 204)
  const original = (await anna.send(base)).json<ProjectDetail>()
  const team = original.members
    .filter((m) => m.id !== smoke.ivan)
    .map((m) => ({ user_id: m.id, role: m.role }))
  const operation = { method: 'PUT' as const, version: original.version }
  const preview = await anna.send(base + '/members', { ...operation, body: { members: team, preview: true } })
  assert.equal(preview.statusCode, 200)
  assert.deepEqual(
    preview.json().removed.map((p: { id: string }) => p.id),
    [smoke.ivan],
  )
  assert.equal((await ivan.send(base)).statusCode, 200)
  const result = await anna.send(base + '/members', { ...operation, body: { members: team } })
  assert.equal(result.statusCode, 200)
  assert.equal(result.json().version, original.version + 1)
  assert.equal((await ivan.send(base)).statusCode, 404)
  assert.equal((await ivan.send(target, bookmark)).statusCode, 404)
})

test('B1-03 B1-01: one-project guest invitation, explicit visibility, no organization directory', async (t) => {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const admin = await f.login()
  const body = { email: 'visitor@example.test', roles: ['guest'] }
  assert.equal((await admin.send('/invitations', { method: 'POST', body })).statusCode, 422)
  const result = await admin.send('/invitations', {
    method: 'POST',
    body: { ...body, project_id: smokeProjects.north },
  })
  assert.equal(result.statusCode, 201)
  const token = await f.mailFor(body.email)
  const guest = f.browser()
  const joined = await guest.send('/api/v1/auth/accept-invitation', {
    method: 'POST',
    body: { token, name: 'Гость', password: f.password },
  })
  assert.equal(joined.statusCode, 200)
  assert.equal((await guest.send('/members')).statusCode, 403)
  const visible = (await guest.send('/projects')).json<Page<Project>>()
  assert.equal(visible.data.length, 1)
  assert.deepEqual(visible.data[0]!.permissions.sort(), ['comment.shared', 'project.view'])
  assert.equal((await guest.send('/projects/' + smokeProjects.south)).statusCode, 404)
})
