import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { alertFixture } from '../fixtures/ops-incidents.js'
import { smoke } from '../fixtures/api.js'
import { call, post, patch, put } from '../fixtures/service-wire.js'
import type { WorkflowDraft } from '../../packages/contracts/src/workflows.js'
import type { IssueDetail } from '../../packages/contracts/src/types.js'

test('S2-04 B3-04: incident operations cannot be bypassed through generic issue, form or workflow publication commands', async (t) => {
  const f = await alertFixture(t)
  const created = await f.signal(f.inputAlert())
  const d = await f.incident(created.incident_id!)
  const path = '/issues/' + d.issue.id
  const issue = await call<IssueDetail>(f.admin, path)
  assert.equal(issue.type.code, 'INCIDENT')
  assert.ok(!issue.permissions.includes('issue.transition'))
  assert.equal(
    (
      await f.admin.send(
        '/projects/' + f.project_id + '/issues',
        post({ summary: 'Обход', type_id: issue.type_id }),
      )
    ).statusCode,
    422,
  )
  assert.equal((await f.admin.send(path + '/transitions')).json().data.length, 0)
  const arc = await f.run(smoke.anna, (tx) =>
    tx
      .selectFrom('transitions')
      .select('id')
      .where('from_status_id', '=', issue.status_id)
      .executeTakeFirstOrThrow(),
  )
  assert.equal(
    (await f.admin.send(path + '/transitions', post({ transition_id: arc.id, fields: {} }, issue.version)))
      .statusCode,
    403,
  )
  assert.equal((await f.admin.send(path + '/archive', post({}, issue.version))).statusCode, 409)
  assert.equal((await f.admin.send(path, { method: 'DELETE', version: issue.version })).statusCode, 409)
  const type_id = f.project.types.find((x) => x.code === 'TASK')!.id
  const preview = await f.admin.send(
    path + '/convert/preview',
    post({ type_id, status_id: f.project.statuses[0]!.id }, issue.version),
  )
  assert.equal(preview.statusCode, 422, preview.body)
  const schema = '/schemes/' + f.project.scheme_id
  const draft = await call<WorkflowDraft>(f.admin, schema + '/drafts', post(), 201)
  assert.equal(
    draft.graph.states.some((s) => s.status_id === issue.status_id),
    false,
  )
  const published = await f.admin.send('/drafts/' + draft.id + '/publish', post({}, draft.version))
  assert.equal(published.statusCode, 200, published.body)
  const after = await call<IssueDetail>(f.admin, path)
  assert.equal(after.status.id, issue.status_id)
  assert.equal(after.version, issue.version)
  const changed = await f.command(d, 'ack')
  assert.equal(changed.state, 'ACKNOWLEDGED')
  assert.ok((await f.create()).id)
  assert.equal((await f.workspace()).incidents.data.length, 1)
})
test('S2-02 S2-04: every read filters the incident, its signals and cause after a visibility change and after responder permissions are revoked', async (t) => {
  const f = await alertFixture(t)
  const d = await f.incident((await f.signal(f.inputAlert())).incident_id!)
  const project = '/projects/' + f.project_id
  const level = await call<{ id: string }>(
    f.admin,
    project + '/security-levels',
    post({ name: 'Дежурный руководитель', members: [{ user_id: smoke.anna }] }),
    201,
  )
  const path = '/issues/' + d.issue.id
  const issue = await call<IssueDetail>(f.admin, path)
  await call(f.admin, path, patch({ security_level_id: level.id }, issue.version))
  const detail = '/ops/incidents/' + d.id
  assert.equal((await f.agent.send(detail)).statusCode, 404)
  assert.equal((await f.agent.send(detail + '/ack', post({}, d.version))).statusCode, 404)
  assert.equal((await f.workspace()).groups.data.length, 0)
  assert.equal((await f.workspace()).incidents.data.length, 0)
  assert.equal((await f.admin.send(detail)).statusCode, 200)
  const scheme = await f.admin.send(project + '/permission-scheme')
  await call(
    f.admin,
    project + '/permission-scheme',
    put({ bindings: [], grants: [] }, scheme.json().version),
  )
  assert.equal((await f.deliver(f.inputAlert())).statusCode, 403)
  assert.equal((await f.admin.send(detail + '/ack', post({}, d.version))).statusCode, 403)
  assert.equal((await f.admin.send('/ops/incidents/' + randomUUID())).statusCode, 404)
  assert.equal((await f.admin.send('/ops/problems/' + randomUUID())).statusCode, 404)
})
test('S2-01 S2-02 S2-05: cursor pages are independent and an operator cannot bypass owner checks or create an inconsistent review', async (t) => {
  const f = await alertFixture(t)
  const first = await f.signal(f.inputAlert())
  await f.signal(f.inputAlert({ fingerprint: 'other' }))
  const one = await f.workspace('?section=incidents&limit=1')
  assert.ok(one.incidents.next_cursor)
  const two = await f.workspace(
    '?section=incidents&limit=1&cursor=' + encodeURIComponent(one.incidents.next_cursor),
  )
  assert.notEqual(one.incidents.data[0]!.id, two.incidents.data[0]!.id)
  const d = await f.incident(first.incident_id!)
  const path = '/ops/incidents/' + d.id
  const action = { summary: 'Проверить доставку', due_date: '2030-01-02', owner_id: f.customer_id }
  assert.equal((await f.agent.send(path + '/actions', post(action, d.version))).statusCode, 422)
  const linked = await f.command(d, 'actions', { ...action, owner_id: smoke.ivan })
  const review = { timeline: 'Падение', lessons: 'Проверка', no_actions_reason: 'Действий нет' }
  assert.equal((await f.agent.send(path + '/review', put(review, linked.version))).statusCode, 422)
  assert.equal((await f.agent.send(path + '/ack', post({}, d.version))).statusCode, 412)
  for (const summary of ['Причина 1', 'Причина 2'])
    await call(
      f.agent,
      '/ops/problems',
      post({ service_id: f.service_id, summary, root_cause: '', workaround: '', incident_ids: [d.id] }),
      201,
    )
  const page = await f.workspace('?limit=1&section=problems')
  assert.ok(page.problems.next_cursor)
  const next = await f.workspace(
    '?limit=1&section=problems&cursor=' + encodeURIComponent(page.problems.next_cursor),
  )
  assert.notEqual(page.problems.data[0]!.id, next.problems.data[0]!.id)
})
