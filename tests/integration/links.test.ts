import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedIssues } from '../../packages/db/src/seed-issues.js'
import { smokeProjects } from '../../packages/db/src/seed-projects.js'
import { apiFixture, smoke, type Browser } from '../fixtures/api.js'

const path = (id: string) => '/issues/' + id
const links = (id: string) => path(id) + '/links'
const create = (target: string, kind = 'BLOCKS', version = 1) => ({
  method: 'POST' as const,
  version,
  body: { target_id: target, kind },
  key: randomUUID(),
})
const read = async (user: Browser, id: string) => (await user.send(path(id))).json<IssueDetail>()

async function fixture(t: TestContext) {
  const f = await apiFixture(t)
  await seedIssues(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const project = (
    await anna.send('/projects', {
      method: 'POST',
      body: { key: 'PAY', name: 'Платежи', kind: 'SOFTWARE', template: 'STANDARD' },
    })
  ).json<ProjectDetail>()
  async function issue(summary: string, projectId: string = smokeProjects.north, type: string = smokeProjects.bug) {
    const res = await anna.send('/projects/' + projectId + '/issues', {
      method: 'POST',
      body: { summary, type_id: type },
    })
    assert.equal(res.statusCode, 201, res.body)
    return res.json<IssueDetail>()
  }
  const a = await issue('Описание возврата')
  const b = await issue('Проверка возврата')
  const secret = await issue('Внутренний договор', project.id, project.types[0]!.id)
  return { ...f, anna, ivan, project, a, b, secret }
}

test('W1-06 A3-03 A3-04 W2-02: directional edges update both issues once and can be removed from either side', async (t) => {
  const { anna, ivan, db, a, b, secret } = await fixture(t)
  const request = create(b.id)
  const created = await anna.send(links(a.id), request)
  assert.equal(created.statusCode, 201, created.body)
  const edge = created.json()
  assert.equal(created.headers.location, '/api/v1/tenants/' + smoke.north + links(a.id) + '/' + edge.id)
  assert.deepEqual((await anna.send(links(a.id), request)).json(), edge)
  assert.equal(
    (await anna.send(links(a.id), { ...request, body: create(b.id, 'RELATES').body })).statusCode,
    409,
  )
  assert.equal((await anna.send(links(a.id), create(b.id, 'BLOCKS', 2))).statusCode, 409)
  const left = await read(ivan, a.id)
  const right = await read(ivan, b.id)
  assert.deepEqual([left.version, right.version], [2, 2])
  assert.deepEqual(left.links, [edge])
  assert.deepEqual(edge.issue, { id: b.id, key: b.key, summary: b.summary })
  assert.equal(edge.direction, 'OUTGOING')
  assert.equal(right.links[0]?.direction, 'INCOMING')
  assert.equal(right.links[0]?.issue.key, a.key)
  assert.equal(right.links[0]?.id, edge.id)
  const remove = { method: 'DELETE' as const, key: randomUUID(), version: 2 }
  const target = links(b.id) + '/' + edge.id
  assert.equal((await anna.send(links(secret.id) + '/' + edge.id, remove)).statusCode, 404)
  assert.equal((await ivan.send(target, { ...remove, version: 1 })).statusCode, 412)
  assert.equal((await ivan.send(target, remove)).statusCode, 204)
  assert.equal((await ivan.send(target, remove)).statusCode, 204)
  assert.equal((await ivan.send(target, { ...remove, key: randomUUID() })).statusCode, 404)
  for (const id of [a.id, b.id]) {
    const result = await read(anna, id)
    assert.deepEqual(result.links, [])
    assert.equal(result.version, 3)
    const log = (await anna.send(path(id) + '/history')).json().data
    assert.deepEqual(
      log.map((row: { action: string }) => row.action),
      ['issue.unlinked', 'issue.linked', 'issue.created'],
    )
    assert.equal(log[0].changes.link.from.key, id === a.id ? b.key : a.key)
    assert.deepEqual(log[0].changes.link.from, log[1].changes.link.to)
  }
  await withTenant(db, smoke.north, async (tx) => {
    assert.equal((await tx.selectFrom('issue_links').selectAll().execute()).length, 0)
    const events = await tx
      .selectFrom('outbox_events')
      .select('id')
      .where('event_type', 'in', ['issue.linked', 'issue.unlinked'])
      .execute()
    assert.equal(events.length, 4)
  })
})

test('W1-06 B1-05 W2-02: a private endpoint disappears from links, history and command replay after revocation', async (t) => {
  const { anna, ivan, project, a, secret, login } = await fixture(t)
  const request = create(secret.id, 'DUPLICATES')
  assert.equal((await ivan.send(links(a.id), request)).statusCode, 404)
  const members = (role?: string) => ({
    method: 'PUT' as const,
    body: {
      members: [
        { user_id: smoke.anna, role: 'project_admin' },
        ...(role ? [{ user_id: smoke.ivan, role }] : []),
      ],
    },
  })
  const team = '/projects/' + project.id + '/members'
  assert.equal((await anna.send(team, { ...members('viewer'), version: 1 })).statusCode, 200)
  assert.equal((await ivan.send(links(a.id), request)).statusCode, 403)
  assert.equal((await anna.send(team, { ...members('member'), version: 2 })).statusCode, 200)
  const result = await ivan.send(links(a.id), request)
  assert.equal(result.statusCode, 201, result.body)
  assert.equal((await read(ivan, a.id)).links[0]?.issue.key, secret.key)
  assert.equal((await anna.send(team, { ...members(), version: 3 })).statusCode, 200)
  assert.equal((await ivan.send(links(a.id), request)).statusCode, 404)
  assert.equal(
    (await ivan.send(links(a.id) + '/' + result.json().id, { method: 'DELETE', version: 2 })).statusCode,
    404,
  )
  assert.deepEqual((await read(ivan, a.id)).links, [])
  const history = await ivan.send(path(a.id) + '/history?limit=1')
  assert.equal(history.json().data[0].action, 'issue.created')
  assert.equal(history.json().has_more, false)
  assert.equal(history.body.includes(secret.key), false)
  assert.equal((await read(anna, secret.id)).links[0]?.direction, 'INCOMING')
  const elena = await login('elena@north.test')
  assert.equal((await elena.send(links(a.id), request)).statusCode, 403)
  const other = await login('pavel@south.test')
  other.tenant = smoke.south
  const south = (await other.send('/issues/by-key/SHOP-42')).json<IssueDetail>()
  assert.ok(south.id)
  assert.equal((await anna.send(links(a.id), create(south.id, 'BLOCKS', 2))).statusCode, 404)
  assert.equal((await read(anna, a.id)).version, 2)
})

test('W1-06 A3-04: simultaneous opposite RELATES requests serialize without deadlock, self and duplicate links are rejected', async (t) => {
  const { anna, ivan, a, b, db } = await fixture(t)
  assert.equal((await anna.send(links(a.id), create(a.id.toUpperCase()))).statusCode, 422)
  assert.equal((await anna.send(links(a.id), create(b.id, 'UNKNOWN'))).statusCode, 422)
  assert.equal((await anna.send(links(a.id), { ...create(b.id), version: undefined })).statusCode, 428)
  const attempts = await Promise.all([
    anna.send(links(a.id), create(b.id, 'RELATES')),
    ivan.send(links(b.id), create(a.id, 'RELATES')),
  ])
  assert.deepEqual(attempts.map((r) => r.statusCode).sort(), [201, 412])
  const [first, second] = [a.id, b.id].sort()
  const rows = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('issue_links').select(['source_id', 'target_id', 'kind']).execute(),
  )
  assert.deepEqual(rows, [{ source_id: first, target_id: second, kind: 'RELATES' }])
  for (const [left, right] of [
    [a, b],
    [b, a],
  ] as const) {
    assert.equal((await read(anna, left.id)).links[0]?.direction, 'BOTH')
    assert.equal((await anna.send(links(left.id), create(right.id, 'RELATES', 2))).statusCode, 409)
  }
  assert.equal((await anna.send(links(a.id), create(b.id, 'BLOCKS', 2))).statusCode, 201)
  assert.equal((await anna.send(links(b.id), create(a.id, 'BLOCKS', 3))).statusCode, 201)
  assert.equal((await read(anna, b.id)).links.length, 3)
})
