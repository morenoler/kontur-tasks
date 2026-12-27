import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import type { DisplayField } from '../../packages/contracts/src/fields.js'
import type { IssueDetail, Transition } from '../../packages/contracts/src/types.js'
import type { Validation } from '../../packages/contracts/src/workflows.js'
import { withTenant } from '../../packages/db/src/index.js'
import { smoke } from '../fixtures/api.js'
import { setup, patch, post } from '../fixtures/workflow.js'

async function environment(t: TestContext) {
  const f = await setup(t)
  const { anna, ivan, p, draft } = f
  const members = [
    { user_id: smoke.anna, role: 'project_admin' },
    { user_id: smoke.ivan, role: 'member' },
  ]
  const project = '/projects/' + p.id
  const membership = await anna.send(project + '/members', {
    method: 'PUT',
    version: p.version,
    body: { members },
  })
  assert.equal(membership.statusCode, 200, membership.body)
  const d = await draft(),
    root = '/drafts/' + d.id
  const start = d.graph.transitions.find((tr) => tr.code === 'TODO_DOING')!
  let version = d.version
  const validate = async () => {
    const saved = await anna.send(root, patch({ graph: d.graph }, version))
    assert.equal(saved.statusCode, 200, saved.body)
    version = saved.json().version
    const checked = await anna.send(root + '/validate', post())
    assert.equal(checked.statusCode, 200, checked.body)
    return checked.json<Validation>()
  }
  const publish = async () => {
    const report = await validate()
    assert.ok(report.valid, JSON.stringify(report.errors))
    const active = await anna.send(root + '/publish', post({}, version))
    assert.equal(active.statusCode, 200, active.body)
  }
  const moves = (id: string) => '/issues/' + id + '/transitions'
  const available = async (id: string, who = ivan) => {
    const result = await who.send(moves(id))
    assert.equal(result.statusCode, 200, result.body)
    return result.json<{ data: Transition[] }>().data
  }
  const apply = async (issue: IssueDetail, code: string, who = ivan) => {
    const arc = (await available(issue.id, who)).find((tr) => tr.code === code)!
    const fields = arc.fields.resolution_id?.required
      ? { resolution_id: arc.fields.resolution_id.options[0]!.id }
      : {}
    const result = await who.send(moves(issue.id), post({ transition_id: arc.id, fields }, issue.version))
    assert.equal(result.statusCode, 200, result.body)
    return result.json<IssueDetail>()
  }
  return { ...f, project, start, d, root, validate, publish, moves, available, apply }
}

test('B3-03: guard transitions on assignment, role, date and all children, apply actions once, deliver only after commit', async (t) => {
  const { anna, ivan, create, db, p, start, d, publish, available, apply, moves } = await environment(t)
  start.conditions.all = [
    { op: 'role', role: 'member' },
    { op: 'assigned_to_me' },
    { op: 'has_field', field: 'due_date' },
    { op: 'children_done' },
  ]
  start.actions.items = [
    { op: 'flag', value: true },
    { op: 'assign', to: 'reporter' },
    { op: 'notify', to: 'reporter' },
    { op: 'notify', to: 'creator' },
  ]
  d.graph.transitions.find((tr) => tr.code === 'DOING_REVIEW')!.actions.items = [
    { op: 'notify', to: 'reporter' },
    { op: 'notify', to: 'creator' },
  ]
  await publish()
  const parent = await create(1, p, { assignee_id: smoke.ivan })
  assert.deepEqual(await available(parent.id), [])
  const due_date = '2028-05-01'
  const updated = await anna.send('/issues/' + parent.id, patch({ due_date }))
  assert.equal(updated.statusCode, 200, updated.body)
  assert.deepEqual(await available(parent.id, anna), [])
  const arc = (await available(parent.id))[0]!
  const command = post({ transition_id: arc.id, fields: {} }, 2)
  assert.equal((await anna.send(moves(parent.id), command)).statusCode, 403)
  const child = await create(2, p, {
    parent_id: parent.id,
    type_id: p.types.find((q) => q.code === 'SUBTASK')!.id,
    assignee_id: smoke.ivan,
    due_date,
  })
  assert.deepEqual(await available(parent.id), [])
  assert.equal((await ivan.send(moves(parent.id), post(command.body, 2))).statusCode, 403)
  const started = await apply(child, 'TODO_DOING')
  assert.equal(started.assignee_id, smoke.anna)
  assert.equal(started.flagged, true)
  assert.equal(started.version, 2)
  const inReview = await apply(started, 'DOING_REVIEW')
  await apply(inReview, 'REVIEW_DONE')
  const ok = post(command.body, 2)
  const result = await ivan.send(moves(parent.id), ok)
  assert.equal(result.statusCode, 200, result.body)
  assert.equal(result.json().version, 3)
  assert.equal((await ivan.send(moves(parent.id), ok)).json().version, 3)
  const notices = async (kind = 'WORKFLOW') =>
    (await anna.send('/notifications')).json().data.filter((n: { kind: string }) => n.kind === kind)
  assert.equal((await notices()).length, 0)
  await drainOnce(db, { maxPerTenant: 100 })
  await drainOnce(db, { maxPerTenant: 100 })
  assert.equal((await notices()).length, 1)
  assert.equal((await notices())[0].issue.id, child.id)
  assert.deepEqual(
    (await notices('ASSIGNED')).map((n: { issue: { id: string } }) => n.issue.id).sort(),
    [child.id, parent.id].sort(),
  )
})

test('B3-03 B3-04: validate arc screens, type-check action sources and restrict inputs and permissions at execution', async (t) => {
  const { anna, ivan, create, project, start, d, publish, validate, available, moves } = await environment(t)
  const field = async (name: string, kind: string, required = false, restricted = false) => {
    const screens = [
      { operation: 'VIEW', position: 1, required: false },
      { operation: 'TRANSITION', position: 1, required },
    ]
    const roles = restricted ? ['project_admin'] : ['member', 'project_admin']
    const result = await anna.send(
      project + '/fields',
      post({
        kind,
        name,
        options: [],
        read_roles: roles,
        write_roles: roles,
        contexts: [{ project_id: null, type_id: null, default_value: null, screens }],
      }),
    )
    assert.equal(result.statusCode, 201, result.body)
    return result.json().id as string
  }
  const effort = await field('Оценка', 'NUMBER'),
    ready = await field('Готово к работе', 'CHECKBOX', true)
  const reason = await field('Обоснование', 'TEXT'),
    reviewer = await field('Согласующий', 'USER', false, true)
  const errors = async () => (await validate()).errors.map((e) => e.code)
  start.form.fields = [{ id: randomUUID(), required: true }]
  assert.ok((await errors()).includes('UNAVAILABLE'))
  start.form.fields = [
    { id: reason, required: true },
    { id: effort, required: true },
  ]
  assert.ok((await errors()).includes('MISSING_SOURCE'))
  start.actions.items = [{ op: 'set', field_id: ready, value: 'invalid' }]
  assert.ok((await errors()).includes('INVALID'))
  start.actions.items = [
    { op: 'set', field_id: ready, value: false },
    { op: 'set', field_id: reviewer, value: randomUUID() },
  ]
  assert.ok((await errors()).includes('UNAVAILABLE'))
  start.actions.items = [
    { op: 'set', field_id: ready, value: false },
    { op: 'set', field_id: reviewer, value: smoke.anna },
  ]
  const review = d.graph.transitions.find((tr) => tr.code === 'DOING_REVIEW')!
  review.conditions.all = [
    { op: 'has_field', field: effort },
    { op: 'has_field', field: ready },
  ]
  await publish()
  const issue = await create(1)
  const scheme = (await anna.send('/schemes/' + d.scheme_id)).json()
  assert.deepEqual(
    scheme.fields.map((f: DisplayField) => f.id).sort(),
    [effort, ready, reason, reviewer].sort(),
  )
  const arc = (await available(issue.id, anna))[0]!
  assert.deepEqual(
    arc.fields.custom_fields!.map((x) => [x.id, x.required]),
    [
      [reason, true],
      [effort, true],
    ],
  )
  const input = (custom_fields: Record<string, unknown>) =>
    post({ transition_id: arc.id, fields: { custom_fields } }, 1)
  assert.deepEqual(await available(issue.id), [])
  assert.equal((await ivan.send(moves(issue.id), input({}))).statusCode, 403)
  const invalid = await anna.send(moves(issue.id), input({ [ready]: true, [effort]: '8' }))
  assert.equal(invalid.statusCode, 422, invalid.body)
  assert.deepEqual(
    invalid
      .json()
      .errors.map((e: { field: string }) => e.field)
      .sort(),
    [effort, reason, ready].map((k) => 'custom_fields.' + k).sort(),
  )
  const result = await anna.send(moves(issue.id), input({ [effort]: 0, [reason]: 'Запланировано' }))
  assert.equal(result.statusCode, 200, result.body)
  assert.equal(result.json().version, 2)
  assert.deepEqual(
    Object.fromEntries(result.json().custom_fields.map((x: DisplayField) => [x.id, x.value])),
    { [ready]: false, [effort]: 0, [reason]: 'Запланировано', [reviewer]: smoke.anna },
  )
  assert.ok((await available(issue.id)).some((x) => x.code === 'DOING_REVIEW'))
})

test('B3-03 W2-04: delayed delivery uses current preferences and access, and never substitutes a different recipient', async (t) => {
  const { anna, ivan, db, p, start, publish, apply, available, create, project } = await environment(t)
  start.conditions.all = [{ op: 'role', role: 'project_admin' }]
  start.actions.items = [{ op: 'notify', to: 'assignee' }]
  await publish()
  const issue = await create(1, p, { assignee_id: smoke.ivan })
  assert.deepEqual(await available(issue.id), [])
  await apply(issue, 'TODO_DOING', anna)
  const pref = async (workflow: boolean, version: number) => {
    const saved = await ivan.send('/api/v1/me', patch({ preferences: { workflow } }, version))
    assert.equal(saved.statusCode, 200, saved.body)
  }
  const count = () =>
    withTenant(
      db,
      smoke.north,
      async (tx) =>
        (
          await tx
            .selectFrom('notifications')
            .select('id')
            .where('user_id', '=', smoke.ivan)
            .where('kind', '=', 'WORKFLOW')
            .execute()
        ).length,
    )
  await pref(false, 1)
  await drainOnce(db, { maxPerTenant: 100 })
  assert.equal(await count(), 0)
  await pref(true, 2)
  const second = await create(2, p, { assignee_id: smoke.ivan })
  await apply(second, 'TODO_DOING', anna)
  const version = (await anna.send(project)).json().version
  const revoke = await anna.send(project + '/members', {
    method: 'PUT',
    version,
    body: { members: [{ user_id: smoke.anna, role: 'project_admin' }] },
  })
  assert.equal(revoke.statusCode, 200, revoke.body)
  await drainOnce(db, { maxPerTenant: 100 })
  assert.equal(await count(), 0)
})
