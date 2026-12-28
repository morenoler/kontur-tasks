import { mailTest } from '../fixtures/service-mail.js'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { post, patch } from '../fixtures/workflow.js'
import { serviceFixture } from '../fixtures/service.js'
import type { PortalDecision } from '../../packages/contracts/src/service.js'
import type { WorkflowDraft } from '../../packages/contracts/src/workflows.js'
import type { Transition } from '../../packages/contracts/src/types.js'

async function setup(t: TestContext) {
  const f = await serviceFixture(t)
  const initial = await f.admin.send('/schemes/' + f.project.scheme_id + '/drafts', post())
  assert.equal(initial.statusCode, 201, initial.body)
  const d = initial.json<WorkflowDraft>()
  const root = '/drafts/' + d.id
  const id = (code: string) => f.project.statuses.find((s) => s.code === code)!.id
  const review = d.graph.states.find((x) => x.status_id === id('WAITING_CUSTOMER'))!
  const code = (to: string) =>
    d.graph.transitions.find((x) => x.from_status_id === review.status_id && x.to_status_id === id(to))!.code
  review.approval = {
    policy: 'ALL',
    voters: [f.second_id],
    approve: { code: code('RESOLVED'), resolution_id: f.project.resolutions[0]!.id },
    reject: { code: code('IN_PROGRESS') },
    cancel: [],
  }
  const saved = await f.admin.send(root, patch({ graph: d.graph }, d.version))
  assert.equal(saved.statusCode, 200, saved.body)
  const report = await f.admin.send(root + '/validate', post())
  assert.equal(report.json().valid, true, report.body)
  const published = await f.admin.send(root + '/publish', post({}, saved.json().version))
  assert.equal(published.statusCode, 200, published.body)
  const enter = async () => {
    const request = await f.create()
    const details = (await f.agent.send('/service/requests/' + request.id)).json()
    const issue = '/issues/' + details.issue_id
    const path = issue + '/transitions'
    const list = await f.agent.send(path)
    assert.equal(list.statusCode, 200, list.body)
    const tr = list.json<{ data: Transition[] }>().data.find((x) => x.to_status.code === 'WAITING_CUSTOMER')
    assert.ok(tr, list.body)
    const changed = await f.agent.send(
      path,
      post({ transition_id: tr.id, fields: {} }, (await f.agent.send(issue)).json().version),
    )
    assert.equal(changed.statusCode, 200, changed.body)
    return { request, issue }
  }
  return { ...f, enter }
}
const root = '/portal/help/approvals'
test('S1-08 S1-03: named customer gets a safe read-only card, then casts one authenticated W3 vote without project access', async (t) => {
  const f = await setup(t)
  const { send, mail } = await mailTest(f)
  const voters = '/service/projects/' + f.project_id + '/voters'
  assert.equal((await f.agent.send(voters)).statusCode, 403)
  assert.equal((await f.admin.send(voters)).json().data.length, 2)
  const { request, issue } = await f.enter()
  const items = await f.second.send(root)
  assert.equal(items.statusCode, 200, items.body)
  const first = items.json<{ data: PortalDecision[] }>().data[0]!
  assert.deepEqual(
    Object.keys(first).sort(),
    [
      'id',
      'round',
      'version',
      'key',
      'service',
      'summary',
      'decision',
      'state',
      'can_vote',
      'created_at',
    ].sort(),
  )
  await send()
  assert.equal(mail.length, 1)
  assert.ok(mail[0]!.text.includes('/portal/help/approvals/' + first.id))
  assert.ok(!mail[0]!.text.includes(first.summary))
  const approval = root + '/' + first.id
  for (let i = 0; i < 2; i++) assert.deepEqual((await f.second.send(approval)).json(), first)
  assert.equal(first.can_vote, true)
  assert.equal(first.key, request.key)
  assert.equal((await f.customer.send(approval)).statusCode, 404)
  assert.equal((await f.second.send('/portal/help/requests/' + request.id)).statusCode, 404)
  assert.ok([403, 404].includes((await f.second.send(issue)).statusCode))
  const command = post({ decision: 'APPROVE', comment: 'Можно выполнять' }, first.version)
  const result = await f.second.send(approval + '/votes', command)
  assert.equal(result.statusCode, 200, result.body)
  assert.deepEqual((await f.second.send(approval + '/votes', command)).json(), result.json())
  const answer = result.json<PortalDecision>()
  assert.equal(answer.state, 'APPROVED')
  assert.equal(answer.can_vote, false)
  assert.equal((await f.agent.send(issue)).json().status.code, 'RESOLVED')
  assert.equal(
    (await f.second.send(approval + '/votes', post({ decision: 'REJECT' }, first.version))).statusCode,
    412,
  )
  assert.equal(
    (await f.second.send(approval + '/votes', post({ decision: 'REJECT' }, answer.version))).statusCode,
    409,
  )
  assert.equal((await f.second.send('/portal/help/requests/' + request.id)).statusCode, 404)
})
test('S1-08: declining, paging, revoking the voter and suppressing a late decision', async (t) => {
  const f = await setup(t)
  const { send, mail } = await mailTest(f)
  const { issue } = await f.enter()
  const first = (await f.second.send(root)).json<{ data: PortalDecision[] }>().data[0]!
  const denied = await f.second.send(
    root + '/' + first.id + '/votes',
    post({ decision: 'REJECT' }, first.version),
  )
  assert.equal(denied.statusCode, 200, denied.body)
  assert.equal(denied.json().state, 'REJECTED')
  await send()
  assert.equal(mail.length, 0)
  assert.equal((await f.agent.send(issue)).json().status.code, 'IN_PROGRESS')
  await f.enter()
  const page = (await f.second.send(root + '?limit=1')).json()
  assert.equal(page.has_more, true)
  assert.equal(
    (await f.second.send(root + '?limit=1&cursor=' + encodeURIComponent(page.next_cursor))).json().data[0].id,
    first.id,
  )
  const revoke = await f.admin.send(
    '/service/profiles/' + f.other.id,
    patch({ active: false }, f.other.version),
  )
  assert.equal(revoke.statusCode, 200, revoke.body)
  const path = root + '/' + page.data[0].id
  assert.equal((await f.second.send(path)).statusCode, 404)
  assert.equal((await f.second.send(path + '/votes', post({ decision: 'APPROVE' }, 1))).statusCode, 404)
})
