import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke } from '../fixtures/api.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { IssueDetail, ProjectDetail, Transition } from '../../packages/contracts/src/types.js'

const post = (body: unknown, version?: number) => ({
  method: 'POST' as const,
  body,
  version,
  key: randomUUID(),
})
const classic = { key: 'HIST', name: 'Поддержка партнёров', kind: 'SOFTWARE', template: 'CLASSIC' }
const expected: Record<string, string[]> = {
  OPEN: ['Start:IN_PROGRESS', 'Resolve:RESOLVED', 'Close:CLOSED'],
  IN_PROGRESS: ['Stop:OPEN', 'Resolve:RESOLVED', 'Close:CLOSED'],
  RESOLVED: ['Reopen:REOPENED', 'Close:CLOSED'],
  REOPENED: ['Start:IN_PROGRESS', 'Resolve:RESOLVED', 'Close:CLOSED'],
  CLOSED: ['Reopen:REOPENED'],
}

async function setup(t: TestContext) {
  const f = await apiFixture(t)
  const anna = await f.login()
  const res = await anna.send('/projects', post(classic))
  assert.equal(res.statusCode, 201, res.body)
  const project = res.json<ProjectDetail>()
  const route = '/projects/' + project.id
  const create = async () => {
    const created = await anna.send(
      route + '/issues',
      post({ type_id: project.types.find((v) => v.code === 'TASK')!.id, summary: 'Обращение' }),
    )
    assert.equal(created.statusCode, 201, created.body)
    return created.json<IssueDetail>()
  }
  const actions = async (id: string) => {
    const result = await anna.send('/issues/' + id + '/transitions')
    assert.equal(result.statusCode, 200, result.body)
    return result.json<{ data: Transition[] }>().data
  }
  return { ...f, anna, project, route, create, actions }
}

test('B3-07 B3-02 AC-B3-02: traverse exactly the 12 CLASSIC arcs, preserving DONE timestamps and atomic Start assignment', async (t) => {
  const { anna, db, project, create, actions } = await setup(t)
  assert.equal(project.template, 'CLASSIC')
  assert.equal(project.template_revision, 1)
  assert.deepEqual(
    project.statuses.map((s) => [s.code, s.category]),
    [
      ['OPEN', 'TODO'],
      ['IN_PROGRESS', 'IN_PROGRESS'],
      ['RESOLVED', 'DONE'],
      ['REOPENED', 'TODO'],
      ['CLOSED', 'DONE'],
    ],
  )
  const peer = (await anna.send('/projects', post({ ...classic, key: 'PEER' }))).json<ProjectDetail>()
  assert.deepEqual(peer.statuses, project.statuses)
  const standard = (
    await anna.send('/projects', post({ ...classic, key: 'SIM', template: 'STANDARD' }))
  ).json<ProjectDetail>()
  assert.deepEqual(
    standard.statuses.map((s) => s.code),
    ['TODO', 'DOING', 'REVIEW', 'DONE'],
  )
  const fixed = project.resolutions.find((v) => v.code === 'FIXED')!.id
  const seen = new Set<string>()
  const crossed = new Set<string>()
  let issue = await create()
  assert.equal(issue.status.code, 'OPEN')
  const initial = issue.id
  async function step(name: string) {
    const from = issue.status.code
    const options = await actions(issue.id)
    assert.deepEqual(
      options.map((a) => a.name_en + ':' + a.to_status.code),
      expected[from],
    )
    for (const option of options) seen.add(option.id)
    const action = options.find((o) => o.name_en === name)!
    const done = action.to_status.category === 'DONE'
    const required = done && issue.status.category !== 'DONE'
    assert.equal(Boolean(action.fields.resolution_id?.required), required)
    const route = '/issues/' + issue.id + '/transitions'
    if (required) {
      const invalid = await anna.send(route, post({ transition_id: action.id, fields: {} }, issue.version))
      assert.equal(invalid.statusCode, 422)
    }
    const command = post(
      { transition_id: action.id, fields: required ? { resolution_id: fixed } : {} },
      issue.version,
    )
    const res = await anna.send(route, command)
    assert.equal(res.statusCode, 200, res.body)
    const next = res.json<IssueDetail>()
    assert.deepEqual((await anna.send(route, command)).json(), next)
    assert.equal(next.status.id, action.to_status.id)
    assert.equal(next.version, issue.version + 1)
    assert.equal(next.resolution_id, done ? fixed : null)
    if (name === 'Start') assert.equal(next.assignee?.id, smoke.anna)
    if (!done) assert.equal(next.resolved_at, null)
    else if (issue.status.category === 'DONE') assert.equal(next.resolved_at, issue.resolved_at)
    else assert.ok(next.resolved_at)
    crossed.add(action.id)
    issue = next
  }
  for (const name of [
    'Start',
    'Stop',
    'Resolve',
    'Close',
    'Reopen',
    'Start',
    'Resolve',
    'Reopen',
    'Close',
    'Reopen',
    'Resolve',
    'Reopen',
    'Start',
    'Close',
  ])
    await step(name)
  issue = await create()
  await step('Close')
  assert.equal(seen.size, 12)
  assert.deepEqual(crossed, seen)
  const history = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('issue_changes').selectAll().where('issue_id', '=', initial).execute(),
  )
  assert.equal(history.length, 15)
  const changes = history.filter(
    (item) => Object.hasOwn(item.after_data, 'assignee_id') && Object.hasOwn(item.before_data, 'status_id'),
  )
  assert.equal(changes.length, 1)
  assert.equal(changes[0]!.after_data.assignee_id, smoke.anna)
})

test('B3-07 B1-04: denied assignment, resolution, close and transition constrain both commands and choices', async (t) => {
  const { anna, project, create, route, actions } = await setup(t)
  const issue = await create()
  const path = '/issues/' + issue.id + '/transitions'
  const initial = await actions(issue.id)
  const action = (name: string) => initial.find((item) => item.name_en === name)!.id
  const policy = route + '/permission-scheme'
  let revision = 1
  async function deny(...list: string[]) {
    const res = await anna.send(policy, {
      method: 'PUT',
      version: revision,
      body: {
        bindings: [],
        grants: list.map((right) => ({ subject: { user_id: smoke.anna }, action: right, effect: 'DENY' })),
      },
    })
    assert.equal(res.statusCode, 200, res.body)
    revision = res.json().version
    return (await actions(issue.id)).map((entry) => entry.name_en)
  }
  for (const right of ['issue.assign', 'issue.assignable']) {
    assert.deepEqual(await deny(right), ['Resolve', 'Close'])
    assert.equal(
      (await anna.send(path, post({ transition_id: action('Start'), fields: {} }, 1))).statusCode,
      403,
    )
  }
  const fields = { resolution_id: project.resolutions[0]!.id }
  assert.deepEqual(await deny('issue.transition'), [])
  assert.equal((await anna.send(path, post({ transition_id: action('Close'), fields }, 1))).statusCode, 403)
  assert.deepEqual(await deny('issue.resolve'), ['Start'])
  assert.equal((await anna.send(path, post({ transition_id: action('Close'), fields }, 1))).statusCode, 403)
  assert.deepEqual(await deny('issue.close'), ['Start', 'Resolve'])
  assert.equal((await anna.send(path, post({ transition_id: action('Close'), fields }, 1))).statusCode, 403)
  assert.equal((await anna.send(path, post({ transition_id: action('Resolve'), fields }, 1))).statusCode, 200)
  const reopen = (await actions(issue.id))[0]!
  assert.deepEqual(await deny('issue.resolve'), ['Close'])
  assert.equal((await anna.send(path, post({ transition_id: reopen.id, fields: {} }, 2))).statusCode, 403)
  const close = (await actions(issue.id))[0]!
  assert.equal((await anna.send(path, post({ transition_id: close.id, fields }, 2))).statusCode, 422)
  assert.equal((await anna.send(path, post({ transition_id: close.id, fields: {} }, 2))).statusCode, 200)
  assert.deepEqual(await actions(issue.id), [])
})
