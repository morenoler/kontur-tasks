import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { opsFixture } from '../fixtures/ops.js'
import { smoke, type Browser } from '../fixtures/api.js'
import { call, post, patch, put } from '../fixtures/service-wire.js'
import type {
  ChangeHistory,
  ChangeSummary,
  NewChange,
  ChangeGate,
  OpsChange,
} from '../../packages/contracts/src/ops-changes.js'
import type { IssueDetail, Me } from '../../packages/contracts/src/types.js'
import { createOpsIssue, transitionOpsIssue } from '../../packages/domain/src/ops-issues.js'
import { notifyChangeReview } from '../../packages/domain/src/notifications.js'
import { startChange } from '../../packages/domain/src/ops-change-gate.js'
import { Problem } from '../../packages/domain/src/errors.js'
import { prepareMessage } from '../../packages/domain/src/channels.js'
import type { NotificationItem } from '../../packages/domain/src/notifications.js'

type Page<T> = { data: T[]; next_cursor: string | null }
const path = '/ops/changes'
const url = (item: { id: string }) => path + '/' + item.id
const target = { environment: 'prod', artifact_ref: 'shop:2.1.3' }
const gate = (item: { id: string }, params = target) => url(item) + '/gate?' + new URLSearchParams(params)
const policy = (ids: string[]) => ({
  bindings: [],
  grants: ids.map((user_id) => ({ subject: { user_id }, effect: 'ALLOW', action: 'incident.respond' })),
})

async function setup(t: TestContext) {
  const f = await opsFixture(t)
  const { admin, agent, service_id, project_id } = f
  const at = (minutes: number) => new Date(Date.now() + minutes * 60000).toISOString()
  const draft: NewChange = {
    ...target,
    service_id,
    summary: 'Обновить платёжный сервис',
    risk: 'MEDIUM',
    approver_ids: [smoke.ivan],
    start_at: at(-5),
    end_at: at(60),
    verification_plan: 'Проверить создание заказа',
    rollback_plan: 'Восстановить предыдущий образ',
  }
  const proposal = (input: Partial<NewChange> = {}) =>
    call<OpsChange>(admin, path, post({ ...draft, ...input }), 201)
  const approve = (item: OpsChange, user: Browser = agent) =>
    call<OpsChange>(user, url(item) + '/approve', post({ comment: 'Проверено' }, item.version))
  const status = async (item: OpsChange) =>
    (await call<IssueDetail>(admin, '/issues/' + item.issue_id)).status.code
  const permits = (item: OpsChange, params = target) => call<ChangeGate>(admin, gate(item, params))
  const removeGrant = (id: string) =>
    call(
      admin,
      '/projects/' + project_id + '/permission-scheme',
      put(policy([smoke.anna, smoke.ivan, smoke.elena, smoke.owner].filter((u) => u !== id)), 2),
    )
  const start = (item: OpsChange, run_id = randomUUID()) =>
    call<OpsChange>(admin, url(item) + '/start', post({ ...target, run_id }, item.version))
  return { ...f, draft, at, proposal, approve, status, permits, removeGrant, start }
}

test('S2-06 AC-Q2-06: two independent votes reserve a high-risk change. Only the exact approved artifact can start, and one result closes the task', async (t) => {
  const { admin, agent, elena, owner, at, draft, proposal, approve, status, permits, run } = await setup(t)
  const high = { ...draft, risk: 'HIGH' as const, approver_ids: [smoke.ivan, smoke.elena] }
  for (const body of [
    { ...high, approver_ids: [smoke.ivan] },
    { ...high, approver_ids: [smoke.ivan, smoke.anna] },
    { ...high, approver_ids: [smoke.ivan, smoke.ivan.toUpperCase()] },
    { ...high, approver_ids: [smoke.ivan, randomUUID()] },
    { ...high, end_at: at(-15) },
    { ...high, verification_plan: '  ' },
    { ...high, rollback_plan: '' },
    { ...high, environment: 'prod /test' },
  ])
    await call(admin, path, post(body), 422)
  const pending = await proposal(high)
  assert.equal(pending.required, 2)
  assert.equal(pending.can_vote, false)
  assert.equal((await call<OpsChange>(agent, url(pending))).can_vote, true)
  assert.equal(await status(pending), 'CHANGE_REVIEW')
  assert.equal((await permits(pending)).allowed, false)
  const vote = url(pending) + '/approve'
  await call(admin, vote, post({}, pending.version), 403)
  await call(owner, vote, post({}, pending.version), 403)
  const first = await approve(pending)
  assert.equal(first.approvals, 1)
  assert.equal(first.state, 'PENDING')
  await call(agent, vote, post({}, first.version), 409)
  await call(elena, vote, post({}, pending.version), 412)
  const accepted = await approve(first, elena)
  assert.equal(accepted.state, 'RESERVED')
  assert.equal(accepted.approvals, 2)
  assert.equal(await status(pending), 'CHANGE_RESERVED')
  const check = await admin.send(gate(accepted))
  assert.equal(check.statusCode, 200)
  assert.ok(String(check.headers['cache-control']).includes('no-store'))
  assert.deepEqual(check.json(), {
    allowed: true,
    reason: 'APPROVED',
    version: accepted.version,
    valid_until: accepted.end_at,
  })
  for (const params of [
    { ...target, environment: 'qa' },
    { ...target, artifact_ref: 'shop:2.1.4' },
  ]) {
    assert.equal((await permits(accepted, params)).allowed, false)
    await call(
      admin,
      url(accepted) + '/start',
      post({ ...params, run_id: randomUUID() }, accepted.version),
      409,
    )
  }
  const run_id = randomUUID(),
    start = post({ ...target, run_id }, accepted.version)
  const running = await call<OpsChange>(admin, url(accepted) + '/start', start)
  assert.deepEqual(await call(admin, url(accepted) + '/start', start), running)
  assert.equal(running.state, 'RUNNING')
  assert.equal(await status(running), 'CHANGE_RUNNING')
  assert.equal((await permits(running)).reason, 'ALREADY_STARTED')
  await call(admin, url(running), patch({ artifact_ref: 'shop:2.1.4' }, running.version), 409)
  const result = { outcome: 'VERIFIED', details: 'Контрольный заказ создан', run_id }
  await call(admin, url(running) + '/result', post({ ...result, run_id: randomUUID() }, running.version), 409)
  const finish = post(result, running.version)
  const done = await call<OpsChange>(admin, url(running) + '/result', finish)
  assert.equal(done.state, 'VERIFIED')
  assert.equal(done.result, result.details)
  assert.equal(await status(done), 'CHANGE_DONE')
  assert.ok(done.finished_at && done.started_at)
  await call(admin, url(done) + '/result', post(result, done.version), 409)
  const events = await run(smoke.anna, (tx) =>
    tx
      .selectFrom('outbox_events')
      .where('aggregate_id', '=', done.id)
      .orderBy('aggregate_version')
      .select('event_type')
      .execute(),
  )
  assert.deepEqual(
    events.map((x) => x.event_type),
    ['change.review_requested', 'change.approved', 'change.reserved', 'change.started', 'change.verified'],
  )
})

test('AC-S2-02: concurrent overlapping reservations return one 200 and one 409, adjacent times and other environments stay independent', async (t) => {
  const { admin, agent, draft, at, proposal, approve, permits, status } = await setup(t)
  const a = await proposal(),
    b = await proposal({ summary: 'Другой выпуск', start_at: at(30), end_at: at(90) })
  const attempts = await Promise.all(
    [a, b].map((row) => agent.send(url(row) + '/approve', post({}, row.version))),
  )
  assert.deepEqual(attempts.map((r) => r.statusCode).sort(), [200, 409])
  const winner = attempts.find((r) => r.statusCode === 200)!.json<OpsChange>()
  const loser = winner.id === a.id ? b : a
  assert.ok(attempts.some((r) => r.body.includes('WINDOW_OVERLAP')))
  assert.equal((await call<OpsChange>(agent, url(loser))).approvals, 0)
  assert.equal(await status(loser), 'CHANGE_REVIEW')
  const adjacent = await approve(await proposal({ start_at: winner.end_at, end_at: at(130) }))
  assert.equal(adjacent.state, 'RESERVED')
  assert.equal((await permits(adjacent)).reason, 'TOO_EARLY')
  await call(
    admin,
    url(adjacent) + '/start',
    post({ ...target, run_id: randomUUID() }, adjacent.version),
    409,
  )
  assert.equal((await approve(await proposal({ environment: 'staging' }))).state, 'RESERVED')
  const edit = { artifact_ref: 'shop:2.1.4' }
  await call(agent, url(winner), patch(edit, winner.version), 403)
  await call(admin, url(winner), patch(edit, 1), 412)
  const changed = await call<OpsChange>(admin, url(winner), patch(edit, winner.version))
  assert.equal(changed.round, 2)
  assert.equal(changed.approvals, 0)
  assert.equal(changed.state, 'PENDING')
  assert.equal(await status(changed), 'CHANGE_REVIEW')
  assert.equal((await permits(changed)).allowed, false)
  assert.equal((await permits(changed, { ...target, ...edit })).allowed, false)
  await call(admin, url(winner) + '/start', post({ ...target, run_id: randomUUID() }, winner.version), 412)
  const history = await call<Page<ChangeHistory>>(agent, url(changed) + '/history?limit=1')
  assert.equal(history.data[0]!.artifact_ref, edit.artifact_ref)
  assert.equal(history.data[0]!.voters[0]!.decision, null)
  const earlier = await call<Page<ChangeHistory>>(
    agent,
    url(changed) + '/history?limit=1&cursor=' + history.next_cursor,
  )
  assert.equal(earlier.data[0]!.voters[0]!.decision, 'APPROVE')
  assert.equal(earlier.data[0]!.artifact_ref, draft.artifact_ref)
  // Repeatedly proposed windows cannot consume the old reservation. A short
  // window entirely inside the released one can now be approved.
  const inside = await proposal({
    start_at: winner.start_at,
    end_at: new Date(Date.parse(winner.start_at) + 60000).toISOString(),
  })
  assert.equal((await approve(inside)).state, 'RESERVED')
  const list = path + '?service_id=' + draft.service_id + '&state=RESERVED&limit=1'
  const first = await call<Page<ChangeSummary>>(agent, list)
  const second = await call<Page<ChangeSummary>>(agent, list + '&cursor=' + first.next_cursor)
  assert.notEqual(first.data[0]!.id, second.data[0]!.id)
})

test('S2-06: revocation of a voter and a new review both invalidate queued notifications; rejection cannot be used to start a deployment', async (t) => {
  const { admin, agent, elena, customer, proposal, run, approve, permits, removeGrant } = await setup(t)
  const me = await call<Me>(agent, '/api/v1/me')
  await call(agent, '/api/v1/me', patch({ timezone: 'UTC', preferences: { email: true } }, me.user.version))
  const pending = await proposal()
  const inbox = async (user: Browser) =>
    (await call<Page<NotificationItem>>(user, '/notifications')).data.filter((row) => row.kind === 'APPROVAL')
  const notices = await inbox(agent)
  assert.equal(notices.length, 1)
  assert.equal(notices[0]!.issue.id, pending.issue_id)
  assert.deepEqual(notices[0]!.change, {
    project_key: 'HELP',
    service_id: pending.service_id,
    change_id: pending.id,
  })
  assert.equal((await inbox(elena)).length, 0)
  const mail = await run(smoke.anna, (tx) =>
    tx
      .selectFrom('outbox_events')
      .where('aggregate_id', '=', notices[0]!.id)
      .where('event_type', '=', 'notification.created')
      .selectAll()
      .executeTakeFirstOrThrow(),
  )
  const prepare = () => run(smoke.anna, (tx) => prepareMessage(tx, mail, 'EMAIL', new Date()))
  const queued = await prepare()
  assert.equal(queued?.kind, 'EMAIL')
  assert.equal(
    queued.url,
    '/t/north/p/HELP/ops?service=' + pending.service_id + '&tab=changes&change=' + pending.id,
  )
  await call(customer, url(pending), {}, 403)
  await call(elena, gate({ id: randomUUID() }), {}, 404)
  const changed = await call<OpsChange>(
    admin,
    url(pending),
    patch({ approver_ids: [smoke.elena] }, pending.version),
  )
  assert.equal((await inbox(agent)).length, 0)
  assert.equal(await prepare(), null)
  assert.equal((await inbox(elena)).length, 1)
  const rejected = await call<OpsChange>(
    elena,
    url(changed) + '/reject',
    post({ comment: 'Нужно добавить план наблюдения' }, changed.version),
  )
  assert.equal(rejected.state, 'REJECTED')
  assert.equal((await inbox(elena)).length, 0)
  assert.equal((await permits(rejected)).allowed, false)
  await call(elena, url(rejected) + '/approve', post({}, rejected.version), 409)
  const again = await call<OpsChange>(
    admin,
    url(rejected),
    patch({ verification_plan: 'Проверить заказ и наблюдать 10 минут' }, rejected.version),
  )
  const reserved = await approve(again, elena)
  assert.equal((await permits(reserved)).allowed, true)
  const waiting = await proposal({ approver_ids: [smoke.elena] })
  assert.equal((await inbox(elena)).length, 1)
  await removeGrant(smoke.elena)
  assert.equal((await inbox(elena)).length, 0)
  assert.equal((await permits(reserved)).reason, 'APPROVALS_INVALID')
  await call(
    admin,
    url(reserved) + '/start',
    post({ ...target, run_id: randomUUID() }, reserved.version),
    409,
  )
  await call(elena, url(waiting) + '/approve', post({}, waiting.version), 403)
})

test('S2-06 X2-01: read, write and deploy scopes are independent. Rollback closes only the original run', async (t) => {
  const { admin, agent, proposal, approve, removeGrant, draft } = await setup(t)
  const tokenData = { name: 'Контроль выкладки', expires_at: new Date(Date.now() + 86400000).toISOString() }
  async function token(scopes: string[]) {
    const created = await call<{ token: string }>(agent, '/tokens', post({ ...tokenData, scopes }), 201)
    return { authorization: 'Bearer ' + created.token, cookie: undefined, 'x-csrf-token': undefined }
  }
  const read = await token(['read']),
    write = await token(['write']),
    deploy = await token(['deploy']),
    full = await token(['read', 'write', 'deploy'])
  await call(
    agent,
    '/connections',
    post({
      name: 'Сборка',
      provider: 'WEBHOOK',
      external_account: 'repo',
      project_ids: [draft.service_id],
      scopes: ['deploy'],
    }),
    422,
  )
  const created = await proposal({ risk: 'LOW' })
  const authorized = await approve(created)
  const testGate = gate(authorized),
    launch = url(authorized) + '/start',
    finish = url(authorized) + '/result'
  assert.equal((await call<ChangeGate>(agent, testGate, { headers: read })).allowed, true)
  await call(agent, testGate, { headers: write }, 403)
  await call(agent, testGate, { headers: deploy }, 403)
  await call(agent, path, { headers: full, ...post(draft) }, 403)
  await call(agent, url(authorized) + '/approve', { headers: full, ...post({}, authorized.version) }, 403)
  await call(
    agent,
    '/issues/' + authorized.issue_id,
    { headers: deploy, ...patch({ summary: 'Другой заголовок' }) },
    403,
  )
  const run_id = randomUUID(),
    begin = post({ ...target, run_id }, authorized.version)
  await call(agent, launch, { headers: read, ...begin }, 403)
  await call(agent, launch, { headers: write, ...begin }, 403)
  const running = await call<OpsChange>(agent, launch, { headers: deploy, ...begin })
  const result = post(
    { run_id, outcome: 'ROLLED_BACK', details: 'Восстановлен предыдущий образ' },
    running.version,
  )
  await call(agent, finish, { headers: write, ...result }, 403)
  const completed = await call<OpsChange>(agent, finish, { headers: deploy, ...result })
  assert.equal(completed.state, 'ROLLED_BACK')
  assert.equal((await call<ChangeGate>(agent, testGate, { headers: read })).allowed, false)
  const next = await approve(await proposal({ environment: 'staging' }))
  await call(
    agent,
    url(next) + '/start',
    { headers: deploy, ...post({ ...target, environment: 'staging', run_id }, next.version) },
    409,
  )
  assert.equal((await call<OpsChange>(agent, url(next))).state, 'RESERVED')
  await removeGrant(smoke.ivan)
  await call(agent, testGate, { headers: read }, 403)
  await call(agent, launch, { headers: deploy, ...begin }, 403)
  await call(admin, '/organization/features', put({ profile: 'CORE' }))
  await call(admin, testGate, {}, 403)
  await call(agent, testGate, { headers: read }, 403)
})

test('S2-06: invalidated vote blocks final reservation, and an unavailable transition rolls back the full start transaction', async (t) => {
  const { admin, elena, owner, run, proposal, approve, removeGrant, status, permits } = await setup(t)
  const pending = await proposal({ risk: 'HIGH', approver_ids: [smoke.ivan, smoke.elena] })
  const first = await approve(pending)
  await removeGrant(smoke.ivan)
  await call(elena, url(first) + '/approve', post({}, first.version), 409)
  const fresh = await call<OpsChange>(admin, url(first))
  assert.equal(fresh.approvals, 1)
  assert.equal(fresh.version, first.version)
  const revised = await call<OpsChange>(
    admin,
    url(first),
    patch({ approver_ids: [smoke.owner, smoke.elena] }, first.version),
  )
  const reserved = await approve(await approve(revised, owner), elena)
  assert.equal((await permits(reserved)).allowed, true)
  const actions = {
    createOpsIssue,
    notifyChangeReview,
    transitionOpsIssue: async (...args: Parameters<typeof transitionOpsIssue>) => {
      await transitionOpsIssue(...args)
      throw new Problem('DEPENDENCY_UNAVAILABLE')
    },
  }
  await assert.rejects(
    run(smoke.anna, (tx, actor) =>
      startChange(tx, actor, actions, reserved.id, { ...target, run_id: randomUUID() }, reserved.version),
    ),
    /DEPENDENCY_UNAVAILABLE/,
  )
  assert.equal(await status(reserved), 'CHANGE_RESERVED')
  assert.deepEqual(await call(elena, url(first)), reserved)
})
