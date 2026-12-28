import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { withTenant } from '../../packages/db/src/index.js'
import type { Approval, ApprovalRule, VoteResult } from '../../packages/contracts/src/approvals.js'
import type { IssueDetail, Transition } from '../../packages/contracts/src/types.js'
import type { WorkflowGraph, Validation } from '../../packages/contracts/src/workflows.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import { smoke } from '../fixtures/api.js'
import { setup, post, patch } from '../fixtures/workflow.js'

async function environment(t: TestContext) {
  const f = await setup(t)
  const { p, anna, draft, status, create } = f
  const elena = await f.login('elena@north.test')
  const owner = await f.login('owner@north.test')
  const members = [
    { user_id: smoke.anna, role: 'project_admin' },
    { user_id: smoke.ivan, role: 'viewer' },
    { user_id: smoke.elena, role: 'viewer' },
    { user_id: smoke.owner, role: 'member' },
  ]
  const project = '/projects/' + p.id
  const granted = await anna.send(project + '/members', {
    method: 'PUT',
    version: p.version,
    body: { members },
  })
  assert.equal(granted.statusCode, 200, granted.body)
  const d = await draft(),
    root = '/drafts/' + d.id
  const review = d.graph.states.find((x) => x.status_id === status('REVIEW'))!
  const approve = d.graph.transitions.find((x) => x.code === 'REVIEW_DONE')!
  const reject = d.graph.transitions.find((x) => x.code === 'REVIEW_DOING')!
  d.graph.transitions.push({
    ...reject,
    code: 'WITHDRAW',
    name: 'Отозвать',
    name_en: 'Withdraw',
    to_status_id: status('TODO'),
  })
  const rule: ApprovalRule = {
    policy: 'QUORUM',
    quorum: 2,
    voters: [smoke.anna, smoke.ivan, smoke.elena],
    approve: { code: approve.code, resolution_id: p.resolutions[0]!.id },
    reject: { code: reject.code },
    cancel: ['WITHDRAW'],
  }
  review.approval = rule
  const check = async (graph: WorkflowGraph = d.graph) => {
    const saved = await anna.send(root, patch({ graph }, d.version))
    assert.equal(saved.statusCode, 200, saved.body)
    d.version = saved.json().version
    const report = await anna.send(root + '/validate', post())
    assert.equal(report.statusCode, 200, report.body)
    return report.json<Validation>()
  }
  const publish = async () => {
    const report = await check()
    assert.ok(report.valid, JSON.stringify(report.errors))
    const result = await anna.send(root + '/publish', post({}, d.version))
    assert.equal(result.statusCode, 200, result.body)
  }
  const issuePath = (id: string) => '/issues/' + id
  const move = async (issue: IssueDetail, code: string) => {
    const path = issuePath(issue.id) + '/transitions'
    const arc = (await anna.send(path)).json<{ data: Transition[] }>().data.find((tr) => tr.code === code)
    assert.ok(arc, code)
    const res = await anna.send(path, post({ transition_id: arc.id, fields: {} }, issue.version))
    assert.equal(res.statusCode, 200, res.body)
    return res.json<IssueDetail>()
  }
  const enter = async (n = 1) => move(await move(await create(n), 'TODO_DOING'), 'DOING_REVIEW')
  const rounds = async (issue: IssueDetail, who = anna, query = '') => {
    const result = await who.send(issuePath(issue.id) + '/approvals' + query)
    assert.equal(result.statusCode, 200, result.body)
    return result.json<{ data: Approval[]; has_more: boolean; next_cursor: string | null }>()
  }
  return {
    ...f,
    project,
    elena,
    owner,
    rule,
    root,
    d,
    review,
    approve,
    reject,
    check,
    publish,
    move,
    enter,
    rounds,
  }
}
const votePath = (id: string) => '/approvals/' + id + '/votes'
const yes = (version: number) => post({ decision: 'APPROVE', comment: 'Согласовано' }, version)
const no = (version: number) => post({ decision: 'REJECT' }, version)

test('W3-04 AC-W3-04 B3-03: two of three, replay, direct transition denied, late rejection, new round and manual cancellation', async (t) => {
  const { p, anna, ivan, elena, owner, db, current, publish, move, enter, rounds } = await environment(t)
  await publish()
  const issue = await enter(),
    path = '/issues/' + issue.id
  const open = (await rounds(issue, ivan)).data[0]!
  assert.equal(open.state, 'OPEN')
  assert.equal(open.round, 1)
  assert.equal(open.quorum, 2)
  assert.equal(open.voters.length, 3)
  assert.deepEqual(open.decisions, ['APPROVE', 'REJECT'])
  assert.deepEqual((await rounds(issue, owner)).data[0]!.decisions, [])
  const endpoint = votePath(open.id)
  assert.equal((await owner.send(endpoint, yes(1))).statusCode, 403)
  assert.equal((await owner.send(votePath(randomUUID()), yes(1))).statusCode, 404)
  assert.deepEqual((await ivan.send(path + '/transitions')).json().data, [])
  const listed = await anna.send(path + '/transitions')
  assert.deepEqual(
    listed.json().data.map((a: Transition) => a.code),
    ['WITHDRAW'],
  )
  const version = (await current()).workflow_version_id
  const arcs = await withTenant(db, smoke.north, (tx) =>
    tx
      .selectFrom('transitions')
      .select(['id', 'code'])
      .where('workflow_version_id', '=', version)
      .where('code', 'in', ['REVIEW_DONE', 'REVIEW_DOING'])
      .execute(),
  )
  assert.equal(arcs.length, 2)
  for (const arc of arcs)
    for (const user of [ivan, anna]) {
      const bypass = await user.send(
        path + '/transitions',
        post({ transition_id: arc.id, fields: {} }, issue.version),
      )
      assert.equal(bypass.statusCode, 403, bypass.body)
    }
  await drainOnce(db, { maxPerTenant: 100 })
  const inbox = (await ivan.send('/notifications')).json().data
  assert.equal(inbox.filter((n: { kind: string }) => n.kind === 'APPROVAL').length, 1)
  const cmd = yes(1)
  const first = await ivan.send(endpoint, cmd)
  assert.equal(first.statusCode, 200, first.body)
  assert.equal(first.json<VoteResult>().approval.state, 'OPEN')
  assert.equal(first.json().issue_version, issue.version)
  assert.equal((await ivan.send(endpoint, no(2))).statusCode, 409)
  assert.equal((await elena.send(endpoint, yes(1))).statusCode, 412)
  const second = await elena.send(endpoint, yes(2))
  assert.equal(second.statusCode, 200, second.body)
  assert.equal(second.json().approval.state, 'APPROVED')
  assert.equal(second.json().issue_version, issue.version + 1)
  assert.equal((await anna.send(endpoint, no(3))).statusCode, 409)
  assert.deepEqual((await ivan.send(endpoint, cmd)).json(), first.json())
  const done = (await anna.send(path)).json<IssueDetail>()
  assert.equal(done.status.code, 'DONE')
  assert.equal(done.resolution_id, p.resolutions[0]!.id)
  const reentered = await move(await move(await move(done, 'DONE_TODO'), 'TODO_DOING'), 'DOING_REVIEW')
  const next = (await rounds(reentered)).data[0]!
  assert.equal(next.round, 2)
  assert.ok(next.voters.every((v) => v.decision === null))
  const rejected = await ivan.send(votePath(next.id), no(1))
  assert.equal(rejected.statusCode, 200, rejected.body)
  assert.equal(rejected.json().approval.state, 'REJECTED')
  const back = (await anna.send(path)).json<IssueDetail>()
  assert.equal(back.status.code, 'DOING')
  const withdrawn = await move(await move(back, 'DOING_REVIEW'), 'WITHDRAW')
  assert.equal(withdrawn.status.code, 'TODO')
  const page = await rounds(withdrawn, anna, '?limit=1')
  assert.equal(page.has_more, true)
  assert.equal(page.data[0]!.state, 'CANCELLED')
  const older = await rounds(withdrawn, anna, '?limit=1&cursor=' + encodeURIComponent(page.next_cursor!))
  assert.equal(older.data[0]!.id, next.id)
  const audit = await withTenant(db, smoke.north, (tx) =>
    tx
      .selectFrom('audit_log')
      .select(['actor_id', 'changes'])
      .where('target_id', '=', open.id)
      .where('action', '=', 'approval.transitioned')
      .executeTakeFirstOrThrow(),
  )
  assert.equal(audit.actor_id, smoke.elena)
  assert.equal((audit.changes as { executor: string }).executor, 'approval:' + open.id)
})
test('W3-04 AC-W3-04 B3-02: ALL, serial competing votes and failed final transition roll back the decision', async (t) => {
  const { anna, ivan, elena, approve, review, rule, publish, enter, rounds } = await environment(t)
  review.approval = { ...rule, policy: 'ALL', quorum: undefined }
  approve.conditions.all = [{ op: 'has_field', field: 'due_date' }]
  await publish()
  const issue = await enter(),
    path = '/issues/' + issue.id
  const open = (await rounds(issue)).data[0]!
  assert.equal(open.quorum, 3)
  const votes = votePath(open.id)
  const results = await Promise.all([ivan.send(votes, yes(1)), elena.send(votes, yes(1))])
  assert.deepEqual(results.map((x) => x.statusCode).sort(), [200, 412])
  const remaining = results[0]!.statusCode === 200 ? elena : ivan
  assert.equal((await remaining.send(votes, yes(2))).json().approval.state, 'OPEN')
  const failed = await anna.send(votes, yes(3))
  assert.equal(failed.statusCode, 403, failed.body)
  const still = (await rounds(issue)).data[0]!
  assert.equal(still.state, 'OPEN')
  assert.equal(still.version, 3)
  assert.equal(still.voters.filter((v) => v.decision === 'APPROVE').length, 2)
  assert.equal((await anna.send(path)).json().version, issue.version)
  const fixed = await anna.send(path, patch({ due_date: '2029-01-29' }, issue.version))
  assert.equal(fixed.statusCode, 200, fixed.body)
  const done = await anna.send(votes, yes(3))
  assert.equal(done.statusCode, 200, done.body)
  assert.equal(done.json().approval.state, 'APPROVED')
  assert.equal(done.json().issue_version, issue.version + 2)
})
test('W3-04 B3-04: reject invalid voters, thresholds, ambiguous outcomes and bypass arcs before publishing', async (t) => {
  const { anna, rule, review, root, d, check } = await environment(t)
  for (const patchRule of [
    { voters: [] },
    { voters: [smoke.ivan, smoke.ivan] },
    { quorum: 0 },
    { quorum: 4 },
    { policy: 'ALL', quorum: 1 },
    { quorum: undefined },
    { voters: [smoke.anna], quorum: 2 },
  ]) {
    const bad = {
      ...d.graph,
      states: d.graph.states.map((s) => (s === review ? { ...s, approval: { ...rule, ...patchRule } } : s)),
    }
    const answer = await anna.send(root, patch({ graph: bad }, d.version))
    assert.equal(answer.statusCode, 422, answer.body)
  }
  for (const [changes, code] of [
    [{ voters: [smoke.ivan, smoke.pavel] }, 'VOTER_UNAVAILABLE'],
    [{ approve: { code: 'REVIEW_DONE' } }, 'RESOLUTION_REQUIRED'],
    [{ reject: { ...rule.approve } }, 'APPROVAL_OUTCOMES'],
    [{ cancel: [] }, 'APPROVAL_EXIT'],
    [{ reject: { code: 'UNKNOWN' } }, 'APPROVAL_OUTCOMES'],
  ] as const) {
    review.approval = { ...rule, ...changes } as ApprovalRule
    const result = await check()
    assert.ok(!result.valid)
    assert.ok(
      result.errors.some((e) => e.code === code),
      JSON.stringify(result.errors),
    )
  }
})

test('W3-04 B3-04: publish enrolls existing issues, preserves open voters and forbids redirecting a pending approval', async (t) => {
  const { anna, ivan, elena, create, publish, draft, status, move, rounds } = await environment(t)
  const issue = await move(await move(await create(1), 'TODO_DOING'), 'DOING_REVIEW')
  assert.equal((await rounds(issue)).data.length, 0)
  await publish()
  const first = (await rounds(issue)).data[0]!
  assert.equal(first.voters.length, 3)
  const endpoint = votePath(first.id)
  assert.equal((await ivan.send(endpoint, yes(1))).statusCode, 200)
  const newer = await draft()
  const root = '/drafts/' + newer.id
  const { graph } = newer
  const outcome = graph.transitions.find((t) => t.code === 'REVIEW_DOING')!
  outcome.to_status_id = status('TODO')
  assert.equal((await anna.send(root, patch({ graph }))).statusCode, 200)
  const blocked = await anna.send(root + '/validate', post())
  assert.ok(blocked.json<Validation>().errors.some((e) => e.code === 'OPEN_APPROVAL'))
  assert.equal((await anna.send(root + '/publish', post({}, 2))).statusCode, 422)
  outcome.to_status_id = status('DOING')
  const next = graph.states.find((s) => s.approval)!.approval!
  next.voters = [smoke.anna]
  next.quorum = 1
  assert.equal((await anna.send(root, patch({ graph }, 2))).statusCode, 200)
  const result = await anna.send(root + '/publish', post({}, 3))
  assert.equal(result.statusCode, 200, result.body)
  const carried = (await rounds(issue)).data[0]!
  assert.equal(carried.id, first.id)
  assert.equal(carried.round, 1)
  assert.equal(carried.quorum, 2)
  assert.equal(carried.version, 2)
  assert.equal(carried.voters.length, 3)
  assert.equal(carried.voters.find((v) => v.user_id === smoke.ivan)!.decision, 'APPROVE')
  const decided = await elena.send(endpoint, yes(2))
  assert.equal(decided.statusCode, 200, decided.body)
  assert.equal(decided.json().approval.state, 'APPROVED')
  const nextIssue = await move(await move(await create(2), 'TODO_DOING'), 'DOING_REVIEW')
  const current = (await rounds(nextIssue)).data[0]!
  assert.equal(current.voters.length, 1)
  assert.equal(current.voters[0]!.user_id, smoke.anna)
  assert.equal((await ivan.send(votePath(current.id), yes(1))).statusCode, 403)
})

test('W3-04 B1-05: opening an approval requires access for every voter, later revocation hides votes and replay', async (t) => {
  const { p, project, anna, ivan, db, publish, create, rounds, enter, move } = await environment(t)
  await publish()
  const path = project + '/security-levels'
  const security = await anna.send(path, post({ name: 'Только автор', members: [{ user_id: smoke.anna }] }))
  assert.equal(security.statusCode, 201, security.body)
  const security_level_id = security.json().id
  const hidden = await move(await create(1, p, { security_level_id }), 'TODO_DOING')
  const url = '/issues/' + hidden.id
  const another = await move(await create(3), 'TODO_DOING')
  const arc = (await anna.send('/issues/' + another.id + '/transitions'))
    .json()
    .data.find((a: Transition) => a.code === 'DOING_REVIEW')
  assert.ok(arc)
  assert.ok(!(await anna.send(url + '/transitions')).json().data.some((a: Transition) => a.id === arc.id))
  const failed = await anna.send(
    url + '/transitions',
    post({ transition_id: arc.id, fields: {} }, hidden.version),
  )
  assert.equal(failed.statusCode, 403, failed.body)
  assert.equal((await anna.send(url)).json().version, hidden.version)
  assert.equal((await rounds(hidden)).data.length, 0)
  const open = await enter(2)
  const endpoint = votePath((await rounds(open)).data[0]!.id)
  const cmd = yes(1)
  assert.equal((await ivan.send(endpoint, cmd)).statusCode, 200)
  const now = await anna.send('/issues/' + open.id, patch({ security_level_id }, open.version))
  assert.equal(now.statusCode, 200, now.body)
  for (const r of [
    await ivan.send(endpoint, cmd),
    await ivan.send(endpoint, no(2)),
    await ivan.send('/issues/' + open.id + '/approvals'),
  ]) {
    assert.equal(r.statusCode, 404, r.body)
    assert.ok(!r.body.includes('Согласовано'))
  }
  await drainOnce(db, { maxPerTenant: 100 })
  assert.equal((await ivan.send('/notifications')).json().data.length, 0)
})
