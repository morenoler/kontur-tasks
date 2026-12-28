import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke, type Browser } from '../fixtures/api.js'
import { seedIssues } from '../../packages/db/src/seed-issues.js'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { withTenant, type Db } from '../../packages/db/src/index.js'
import type { Home, IssueDetail, ProjectDetail, Transition } from '../../packages/contracts/src/types.js'
import type { Page } from '../../packages/contracts/src/client.js'

const project = '/projects/' + p.north
const path = project + '/issues'
const body = {
  type_id: p.bug,
  summary: 'Чек приходит дважды',
  assignee_id: smoke.ivan,
  due_date: '2027-01-15',
}
const create = { method: 'POST' as const, key: 'smoke-create-0001', body }
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedIssues(f.db, f.config)
  const anna = await f.login()
  return { ...f, anna }
}
async function issueData(db: Db, id: string) {
  return withTenant(db, smoke.north, async (tx) => ({
    changes: await tx
      .selectFrom('issue_changes')
      .selectAll()
      .where('issue_id', '=', id)
      .orderBy('issue_version')
      .execute(),
    events: await tx
      .selectFrom('outbox_events')
      .selectAll()
      .where('aggregate_id', '=', id)
      .orderBy('aggregate_version')
      .execute(),
  }))
}
async function transitions(user: Browser, id: string) {
  const r = await user.send('/issues/' + id + '/transitions')
  assert.equal(r.statusCode, 200)
  return r.json<Page<Transition>>().data
}
async function step(user: Browser, issue: IssueDetail, to: string) {
  const target = (await transitions(user, issue.id)).find((tr) => tr.to_status.code === to)
  assert.ok(target)
  const result = await user.send('/issues/' + issue.id + '/transitions', {
    method: 'POST',
    version: issue.version,
    body: { transition_id: target.id, fields: to === 'DONE' ? { resolution_id: p.fixed } : {} },
  })
  assert.equal(result.statusCode, 200, result.body)
  assert.equal(result.headers.etag, '"' + (issue.version + 1) + '"')
  assert.equal(result.json<IssueDetail>().status.code, to)
  return result.json<IssueDetail>()
}

test('Q2-01 W1-02 AC-W1-01 B2-06: two commands allocate 42 and 43, replay preserves the response and configuration version', async (t) => {
  const { db, config, anna, login } = await setup(t)
  await seedIssues(db, config)
  const payment = (await anna.send('/projects/' + p.north + '/components')).json().data
  assert.equal(payment.length, 1)
  assert.equal(payment[0].name, 'Payment')
  assert.equal(payment[0].auto_assign, false)
  const [a, b] = await Promise.all([
    anna.send(path, create),
    anna.send(path, { ...create, key: 'second-command' }),
  ])
  assert.equal(a.statusCode, 201, a.body)
  assert.equal(b.statusCode, 201, b.body)
  assert.deepEqual([a.json().key, b.json().key].sort(), ['SHOP-42', 'SHOP-43'])
  assert.notEqual(a.json().id, b.json().id)
  assert.deepEqual((await anna.send(path, create)).json(), a.json())
  assert.equal(a.headers.location, '/api/v1/tenants/' + smoke.north + '/issues/' + a.json().id)
  assert.equal((await anna.send(project)).json().version, 1)
  await withTenant(db, smoke.north, async (tx) => {
    assert.equal((await tx.selectFrom('issues').select('id').execute()).length, 2)
    assert.equal((await tx.selectFrom('issue_keys').select('id').execute()).length, 43)
    assert.equal(
      (await tx.selectFrom('projects').select('next_number').executeTakeFirstOrThrow()).next_number,
      '44',
    )
  })
  const pavel = await login('pavel@south.test')
  pavel.tenant = smoke.south
  const south = await pavel.send('/issues/by-key/SHOP-42')
  assert.equal(south.statusCode, 200)
  assert.equal(south.json().project_id, p.south)
  assert.equal(south.json().summary, 'Заказ в магазине South')
})

test('W1-01 W1-03 AC-B1-01 B2-06: validate edit and assignment, viewer reads only, tenant boundary and home favorites', async (t) => {
  const { anna, login } = await setup(t)
  const member = await login('ivan@north.test')
  const viewer = await login('elena@north.test')
  const pavel = await login('pavel@south.test')
  for (const patch of [
    { summary: ' ' },
    { summary: 'x'.repeat(256) },
    { creator_id: smoke.elena },
    { assignee_id: smoke.elena },
    { assignee_id: smoke.pavel },
    { priority_id: randomUUID() },
    { start_date: '2027-01-16' },
    { due_date: '2027-02-29' },
    { points: -1 },
    { original_seconds: 2.1 },
  ])
    assert.equal((await anna.send(path, { method: 'POST', body: { ...body, ...patch } })).statusCode, 422)
  assert.equal(
    (await member.send(path, { method: 'POST', body: { ...body, reporter_id: smoke.anna } })).statusCode,
    403,
  )
  const issue = (await anna.send(path, create)).json<IssueDetail>()
  assert.equal(issue.key, 'SHOP-42')
  assert.equal(issue.creator.id, smoke.anna)
  assert.equal(issue.reporter_id, smoke.anna)
  assert.equal(issue.assignee?.id, smoke.ivan)
  assert.equal(issue.priority.code, 'NORMAL')
  const url = '/issues/' + issue.id
  assert.deepEqual((await anna.send('/issues/by-key/shop-42')).json(), issue)
  assert.equal((await viewer.send(url)).statusCode, 200)
  assert.deepEqual(await transitions(viewer, issue.id), [])
  const patch = {
    method: 'PATCH' as const,
    version: 1,
    body: { flagged: true, description: '**Воспроизводится**', points: 2.25, remaining_seconds: 3200 },
  }
  assert.equal((await viewer.send(url, patch)).statusCode, 403)
  assert.equal((await pavel.send(url)).statusCode, 404)
  pavel.tenant = smoke.south
  assert.equal((await pavel.send(url)).statusCode, 404)
  const changed = await member.send(url, patch)
  assert.equal(changed.statusCode, 200, changed.body)
  assert.equal(changed.json().points, 2.25)
  assert.equal(changed.json().remaining_seconds, 3200)
  assert.equal((await member.send('/favorites/issue/' + issue.id, { method: 'PUT' })).statusCode, 204)
  assert.equal((await member.send(url)).json().favorite, true)
  const home = (await member.send('/home')).json<Home>()
  assert.deepEqual(
    home.issues.map((i) => i.id),
    [issue.id],
  )
  assert.deepEqual(
    home.favorites.issues.map((i) => i.id),
    [issue.id],
  )
  assert.equal(home.recent_projects[0]?.id, p.north)
  assert.equal((await anna.send('/home')).json<Home>().issues.length, 0)
  const cleared = await member.send(url, {
    method: 'PATCH',
    version: 2,
    body: { assignee_id: null, due_date: null },
  })
  assert.equal(cleared.statusCode, 200)
  assert.equal(cleared.json().assignee, null)
  assert.equal((await member.send('/home')).json<Home>().issues.length, 0)
})

test('W1-04 AC-W1-02 AC-A3-01: hierarchy invariants, competing writes with If-Match, revoked access blocks all replays', async (t) => {
  const { anna, login, db } = await setup(t)
  const member = await login('ivan@north.test')
  const types = (await anna.send(project)).json<ProjectDetail>().types
  const add = (code: string, parent_id?: string) =>
    anna.send(path, {
      method: 'POST',
      body: { type_id: types.find((t) => t.code === code)!.id, summary: code, parent_id },
    })
  const epic = (await add('EPIC')).json<IssueDetail>()
  const task = (await add('STORY', epic.id)).json<IssueDetail>()
  const child = (await add('SUBTASK', task.id)).json<IssueDetail>()
  assert.equal(child.parent?.id, task.id)
  assert.equal((await add('SUBTASK')).statusCode, 422)
  assert.equal((await add('EPIC', task.id)).statusCode, 422)
  assert.equal((await add('SUBTASK', child.id)).statusCode, 422)
  assert.equal((await add('SUBTASK', epic.id)).statusCode, 422)
  const url = '/issues/' + task.id,
    sub = '/issues/' + child.id
  assert.equal((await member.send(url)).json().children[0].id, child.id)
  for (const change of [
    { project_id: p.south },
    { parent_id: null },
    { parent_id: child.id },
    { type_id: p.bug },
    { key: 'NEW-1' },
  ])
    assert.equal((await member.send(sub, { method: 'PATCH', body: change, version: 1 })).statusCode, 422)
  const requests = ['A', 'B'].map((summary) => ({
    method: 'PATCH' as const,
    version: 1,
    key: 'update-' + summary,
    body: { summary },
  }))
  const results = await Promise.all(requests.map((r) => member.send(url, r)))
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 412])
  const winner = results.findIndex((r) => r.statusCode === 200)
  assert.deepEqual((await member.send(url, requests[winner])).json(), results[winner]!.json())
  const { changes, events } = await issueData(db, task.id)
  assert.equal(changes.length, 2)
  assert.equal(events.length, 2)
  assert.equal(events[1]!.event_type, 'issue.updated')
  const revoke = await anna.send(project + '/members', {
    method: 'PUT',
    version: 1,
    body: { members: [{ user_id: smoke.anna, role: 'project_admin' }] },
  })
  assert.equal(revoke.statusCode, 200, revoke.body)
  for (const item of [url, sub, '/issues/by-key/' + task.key, '/issues/by-key/' + child.key])
    assert.equal((await member.send(item)).statusCode, 404)
  assert.equal((await member.send(url, requests[winner])).statusCode, 404)
  assert.equal((await issueData(db, task.id)).events.length, 2)
})

test('B3-01 B3-02 AC-B3-01 Q2-02 Q2-03: exercise all STANDARD arcs, rollback, event payloads, replay, reopen', async (t) => {
  const { anna, db, login } = await setup(t)
  const user = await login('ivan@north.test')
  const created = await anna.send(path, create)
  assert.equal(created.statusCode, 201, created.body)
  assert.equal(created.headers.etag, '"1"')
  let issue = created.json<IssueDetail>()
  assert.equal(issue.status.code, 'TODO')
  const url = '/issues/' + issue.id
  for (const patch of [
    { status_id: randomUUID() },
    { status: 'DONE' },
    { resolution_id: p.fixed },
    { resolved_at: '2027-01-01T00:00:00Z' },
  ])
    assert.equal((await user.send(url, { method: 'PATCH', version: 1, body: patch })).statusCode, 422)
  issue = await step(user, issue, 'DOING')
  issue = await step(user, issue, 'REVIEW')
  const forms = await transitions(user, issue.id)
  const finish = forms.find((tr) => tr.id === p.close)!
  assert.deepEqual(
    finish.fields.resolution_id?.options.map((o) => o.code),
    ['FIXED', 'DUPLICATE', 'WONT_DO'],
  )
  const actions = url + '/transitions'
  const close = {
    method: 'POST' as const,
    version: 3,
    key: 'smoke-close-0001',
    body: { transition_id: p.close, fields: { resolution_id: p.fixed } },
  }
  const stale = await user.send(actions, { ...close, body: { transition_id: randomUUID(), fields: {} } })
  assert.equal(stale.statusCode, 409)
  assert.equal(stale.json().code, 'WORKFLOW_CHANGED')
  for (const fields of [{}, { resolution_id: randomUUID() }])
    assert.equal(
      (await user.send(actions, { ...close, body: { transition_id: p.close, fields } })).statusCode,
      422,
    )
  const snapshot = await issueData(db, issue.id)
  assert.equal(snapshot.changes.length, 3)
  assert.equal(snapshot.events.length, 3)
  const result = await user.send(actions, close)
  assert.equal(result.statusCode, 200, result.body)
  issue = result.json<IssueDetail>()
  assert.equal(issue.status.category, 'DONE')
  assert.equal(issue.version, 4)
  assert.ok(issue.resolved_at)
  assert.equal(issue.resolution_id, p.fixed)
  assert.deepEqual((await user.send(actions, close)).json(), issue)
  assert.equal((await user.send(actions, { ...close, key: 'second-close' })).statusCode, 412)
  const records = await issueData(db, issue.id)
  assert.equal(records.changes.filter((c) => c.kind === 'issue.transitioned').length, 3)
  assert.equal(records.events.length, 4)
  const event = records.events[3]!
  assert.equal(event.event_type, 'issue.transitioned')
  assert.equal(event.actor_id, smoke.ivan)
  assert.deepEqual(event.payload, { from: 'REVIEW', to: 'DONE', resolution_id: p.fixed })
  assert.equal((await user.send('/home')).json<Home>().issues.length, 0)
  issue = await step(user, issue, 'TODO')
  assert.equal(issue.version, 5)
  assert.equal(issue.resolution_id, null)
  assert.equal(issue.resolved_at, null)
  for (const code of ['DOING', 'REVIEW', 'DOING', 'TODO']) issue = await step(user, issue, code)
  assert.equal(issue.version, 9)
})
