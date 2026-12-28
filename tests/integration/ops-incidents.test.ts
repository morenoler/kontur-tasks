import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { smoke } from '../fixtures/api.js'
import { alertFixture } from '../fixtures/ops-incidents.js'
import { call, post, put } from '../fixtures/service-wire.js'
import type { Incident, OpsProblem } from '../../packages/contracts/src/ops-incidents.js'
import type { OpsChange, ChangeGate } from '../../packages/contracts/src/ops-changes.js'
import type { PortalRequest } from '../../packages/contracts/src/service.js'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import { checkGate } from '../../packages/domain/src/ops-change-policy.js'
import { readChange, currentApprovers } from '../../packages/domain/src/ops-change-read.js'
const problems = '/ops/problems'
const incidentPath = (d: Incident) => '/ops/incidents/' + d.id
const portal = (r: PortalRequest) => '/portal/help/requests/' + r.id

test('S2-04 S2-05 AC-Q2-06: two private requests, one acknowledged incident, independent problem, one Bug and the high-risk release gate', async (t) => {
  const f = await alertFixture(t)
  const { admin, agent, elena, customer, second, service_id, command } = f
  const a = await f.create()
  const b = await call<PortalRequest>(
    second,
    '/portal/help/requests',
    post({ ...f.input, answers: { summary: 'Не проходит оплата' } }),
    201,
  )
  const signal = await f.signal(f.inputAlert({ severity: 'SEV1', summary: 'Секрет мониторинга' }))
  let d = await f.incident(signal.incident_id!)
  assert.equal(d.issue.summary, 'Секрет мониторинга')
  for (const r of [a, b]) d = await command(d, 'requests', { request_id: r.id })
  assert.equal(d.requests.length, 2)
  assert.equal((await customer.send(portal(b))).statusCode, 404)
  assert.equal((await second.send(portal(a))).statusCode, 404)
  assert.deepEqual((await customer.send(portal(a))).json(), a)
  assert.equal((await customer.send(incidentPath(d))).statusCode, 403)
  await call(
    agent,
    '/issues/' + d.issue.id + '/comments',
    post({ body: 'Внутреннее обсуждение', visibility: 'INTERNAL' }),
    201,
  )
  d = await command(d, 'ack')
  assert.equal(d.state, 'ACKNOWLEDGED')
  assert.ok(d.events.some((e) => e.kind === 'COMMENT' && e.text === 'Внутреннее обсуждение'))
  const update = {
    impact: 'Проверяем оплату',
    next_update_at: new Date(Date.now() + 3600000).toISOString(),
    confirmed: true,
    request_ids: [a.id, b.id],
  }
  const publish = (body: unknown) => agent.send(incidentPath(d) + '/updates', post(body, d.version))
  assert.equal((await publish({ ...update, confirmed: false })).statusCode, 422)
  assert.equal((await publish({ ...update, request_ids: [a.id, randomUUID()] })).statusCode, 404)
  assert.equal((await publish({ ...update, next_update_at: '2025-01-01T00:00:00Z' })).statusCode, 422)
  assert.equal((await publish({ ...update, request_ids: [] })).statusCode, 422)
  d = await command(d, 'updates', update)
  for (const [client, request] of [
    [customer, a],
    [second, b],
  ] as const) {
    const visible = await call<PortalRequest>(client, portal(request))
    assert.equal(visible.replies.length, 1)
    assert.ok(visible.replies[0]!.body.includes(update.impact))
    assert.ok(visible.replies[0]!.body.includes(update.next_update_at))
    assert.doesNotMatch(JSON.stringify(visible), /Секрет мониторинга|Внутреннее обсуждение/)
  }
  const p = await call<OpsProblem>(
    agent,
    problems,
    post({ service_id, summary: 'Ошибка оплаты', root_cause: '', workaround: '', incident_ids: [d.id] }),
    201,
  )
  assert.equal(p.incidents.length, 1)
  const issue = await call<IssueDetail>(admin, '/issues/' + p.issue.id)
  assert.equal(issue.type.code, 'PROBLEM')
  assert.equal((await agent.send(problems + '/' + p.id + '/close', post({}, p.version))).statusCode, 422)
  d = await command(d, 'recover')
  assert.equal(d.state, 'RECOVERED')
  assert.equal(d.problems[0]!.id, p.id)
  const close = () => agent.send(incidentPath(d) + '/close', post({}, d.version))
  assert.equal((await close()).statusCode, 422)
  const review = { timeline: '10:00 сбой, 10:30 восстановлено', lessons: '', no_actions_reason: '' }
  d = await command(d, 'review', review)
  assert.equal((await close()).statusCode, 422)
  d = await command(d, 'review', { ...review, lessons: 'Отслеживать задержки' })
  assert.equal((await close()).statusCode, 422)
  const action = { summary: 'Устранить потерю соединения', owner_id: smoke.elena, due_date: '2027-01-10' }
  const cmd = post(action, d.version)
  const actionPath = incidentPath(d) + '/actions'
  const [x, y] = await Promise.all([agent.send(actionPath, cmd), agent.send(actionPath, cmd)])
  assert.equal(x.statusCode, 200, x.body)
  assert.deepEqual(y.json(), x.json())
  d = x.json<Incident>()
  d = await command(d, 'actions', action)
  assert.equal(d.actions.length, 1)
  const bug = await call<IssueDetail>(agent, '/issues/' + d.actions[0]!.issue.id)
  assert.equal(bug.type.code, 'BUG')
  assert.equal(bug.due_date, action.due_date)
  assert.equal(bug.assignee?.id, action.owner_id)
  assert.ok(bug.links.some((l) => l.issue.id === d.issue.id))
  d = await command(d, 'close')
  assert.equal(d.state, 'CLOSED')
  assert.equal((await call<OpsProblem>(agent, problems + '/' + p.id)).closed, false)
  const ws = await f.workspace('?include_closed=true')
  assert.equal(ws.incidents.data.length, 1)
  assert.equal(ws.problems.data.length, 1)
  assert.equal(ws.groups.data.length, 1)
  const inbox = await f.run(smoke.anna, (tx) =>
    tx.selectFrom('incident_escalations').selectAll().where('incident_id', '=', d.id).execute(),
  )
  assert.ok(inbox.some((n) => n.result === 'SENT'))
  const target = { environment: 'prod', artifact_ref: 'pay:3.1' }
  const start_at = new Date(Date.now() - 60000),
    end_at = new Date(Date.now() + 3600000)
  const c = await call<OpsChange>(
    admin,
    '/ops/changes',
    post({
      ...target,
      summary: 'Исправить ' + bug.key,
      service_id,
      risk: 'HIGH',
      approver_ids: [smoke.ivan, smoke.elena],
      start_at: start_at.toISOString(),
      end_at: end_at.toISOString(),
      verification_plan: 'Проверить оплату',
      rollback_plan: 'Восстановить образ',
    }),
    201,
  )
  const path = '/ops/changes/' + c.id
  const check = () => call<ChangeGate>(admin, path + '/gate?' + new URLSearchParams(target))
  const one = await call<OpsChange>(agent, path + '/approve', post({}, c.version))
  assert.equal((await check()).allowed, false)
  const two = await call<OpsChange>(elena, path + '/approve', post({}, one.version))
  assert.equal(two.approvals, 2)
  assert.equal((await check()).allowed, true)
  const windows = await f.run(smoke.anna, async (tx, ctx) => {
    const row = await readChange(tx, ctx, c.id)
    const eligible = await currentApprovers(
      tx,
      ctx,
      row,
      row.voters.map((v) => v.user_id),
    )
    return [
      new Date(start_at.getTime() - 1),
      start_at,
      new Date(end_at.getTime() - 1),
      end_at,
      new Date(end_at.getTime() + 1),
    ].map((at) => checkGate({ ...row, eligible, version: Number(row.version) }, target, at).allowed)
  })
  assert.deepEqual(windows, [false, true, true, false, false])
})
test('S2-05: recurring incidents share a cause without closing a problem; rationale and solution are mandatory', async (t) => {
  const f = await alertFixture(t)
  const d = await f.incident((await f.signal(f.inputAlert())).incident_id!)
  const repeat = await f.signal(f.inputAlert({ fingerprint: 'other' }))
  const edit = {
    root_cause: 'Задержка репликации',
    workaround: 'Резервная очередь',
    incident_ids: [d.id, repeat.incident_id!],
  }
  const p = await call<OpsProblem>(
    f.agent,
    problems,
    post({
      service_id: f.service_id,
      summary: 'Повторный сбой',
      root_cause: '',
      workaround: '',
      incident_ids: [],
    }),
    201,
  )
  const path = problems + '/' + p.id
  const merged = await call<OpsProblem>(f.agent, path, put(edit, p.version))
  assert.equal(merged.incidents.length, 2)
  assert.equal((await f.agent.send(path, put(edit, p.version))).statusCode, 412)
  assert.equal(
    (await f.agent.send(path, put({ ...edit, incident_ids: [randomUUID()] }, merged.version))).statusCode,
    404,
  )
  const ack = await f.command(d, 'ack')
  const recovered = await f.command(ack, 'recover')
  const reviewed = await f.command(recovered, 'review', {
    timeline: 'Восстановили переключением',
    lessons: 'Обновить регламент',
    no_actions_reason: 'Действие заведено в общей проблеме',
  })
  const closed = await f.command(reviewed, 'close')
  assert.equal(closed.closed_at !== null, true)
  assert.equal(
    (await f.agent.send(incidentPath(closed) + '/close', post({}, closed.version))).statusCode,
    409,
  )
  assert.equal((await f.workspace()).problems.data.length, 1)
  const fixed = await call<OpsProblem>(f.agent, path + '/close', post({}, merged.version))
  assert.equal(fixed.closed, true)
  assert.equal((await f.agent.send(path, put(edit, fixed.version))).statusCode, 409)
  assert.equal((await f.workspace()).problems.data.length, 0)
  assert.equal((await f.incident(repeat.incident_id!)).state, 'DETECTED')
})
