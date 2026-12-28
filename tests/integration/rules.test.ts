import { readSignals } from '../../packages/domain/src/signals.js'
import { channelHandlers } from '../../apps/worker/src/channels.js'
import { randomBytes } from 'node:crypto'
import push from 'web-push'
import { sql } from 'kysely'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import { integrationHandlers } from '../../apps/worker/src/integrations.js'
import { resolveDelivery } from '../../packages/domain/src/events.js'
import type { HookTransport } from '../../packages/adapters/src/integration-security.js'
import { setRecurrence } from '../../packages/domain/src/recurrence.js'
import { emitEvent } from '../../packages/domain/src/events.js'
import type { RecurrenceInput, Recurrence } from '../../packages/contracts/src/rules.js'
import type { Transition, ProjectDetail } from '../../packages/contracts/src/types.js'
import { processRules } from '../../apps/worker/src/rules.js'
import { asMember } from '../../packages/domain/src/context.js'
import { setRuleState } from '../../packages/domain/src/rules.js'
import { scheduleOne } from '../../packages/domain/src/rule-queue.js'
import type { Db } from '../../packages/db/src/index.js'
import type { Browser } from '../fixtures/api.js'
import type { RuleRun } from '../../packages/contracts/src/rules.js'
import type { PermissionScheme } from '../../packages/contracts/src/policy.js'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke } from '../fixtures/api.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedIssues } from '../../packages/db/src/seed-issues.js'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import type { RuleDraft, RuleDetail } from '../../packages/contracts/src/rules.js'
import type { IssueDetail } from '../../packages/contracts/src/types.js'

const project = '/projects/' + p.north
const scope = { kind: 'PROJECT', project_id: p.north } as const
const payment = '71000000-0000-4000-8000-000000000001'
const draft: RuleDraft = {
  name: 'Назначение дефекта оплаты',
  scope,
  actor_id: smoke.automation,
  trigger: { event: 'issue.created' },
  nodes: [
    {
      id: 'a',
      kind: 'condition',
      jql: 'type = Bug AND component = Payment AND assignee IS EMPTY',
      yes: 'b',
      no: null,
    },
    { id: 'b', kind: 'assign', user_id: smoke.ivan, next: 'c' },
    {
      id: 'c',
      kind: 'comment',
      visibility: 'SHARED',
      body: 'Назначен ответственный по {{issue.key}}',
      next: null,
    },
  ],
}
const post = (body: unknown, version?: number) => ({
  method: 'POST' as const,
  key: randomUUID(),
  body,
  version,
})
const patch = (body: unknown, version = 1) => ({ ...post(body, version), method: 'PATCH' as const })
const path = (id: string) => '/rules/' + id
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedIssues(f.db, f.config)
  const anna = await f.login()
  const create = async (other: Record<string, unknown> = {}) => {
    const action = post({ type_id: p.bug, summary: 'Чек за покупку', component_ids: [payment], ...other })
    const res = await anna.send(project + '/issues', action)
    assert.equal(res.statusCode, 201, res.body)
    return { action, issue: res.json<IssueDetail>() }
  }
  const rule = async (input: RuleDraft = draft) => {
    const action = post(input)
    const response = await anna.send('/rules', action)
    assert.equal(response.statusCode, 201, response.body)
    const result = response.json<RuleDetail>()
    assert.equal(result.state, 'DRAFT')
    assert.equal(result.owner_id, smoke.anna)
    assert.equal(response.headers.etag, '"1"')
    assert.ok(response.headers.location?.endsWith(path(result.id)))
    assert.deepEqual((await anna.send('/rules', action)).json(), result)
    return result
  }
  const publish = async (input: RuleDraft = draft) => {
    const created = await rule(input)
    const response = await anna.send(path(created.id) + '/publish', post({}, created.version))
    assert.equal(response.statusCode, 200, response.body)
    const result = response.json<RuleDetail>()
    assert.equal(result.state, 'ENABLED')
    return result
  }
  return { ...f, anna, create, rule, publish }
}

test('X1-01 X1-03 X1-05 A3-03: неизменяемые редакции, конфликты версий, откат предварительной проверки и изоляция организаций', async (t) => {
  const { db, config, anna, login, rule, create } = await setup(t)
  await seedIssues(db, config)
  const ivan = await login('ivan@north.test')
  const south = await login('owner@north.test')
  south.tenant = smoke.south
  const request = '/rules?project_id=' + p.north
  assert.equal((await ivan.send(request)).statusCode, 403)
  assert.equal((await ivan.send('/rules', post(draft))).statusCode, 403)
  assert.equal(
    (await anna.send('/rules', post({ ...draft, scope: { kind: 'PROJECT', project_id: p.south } })))
      .statusCode,
    404,
  )
  const invalid = [
    { actor_id: smoke.pavel },
    { scope: { kind: 'TENANT' } },
    { nodes: [{ ...draft.nodes[0], yes: 'missing' }] },
    { nodes: [{ ...draft.nodes[1], user_id: smoke.pavel, next: null }] },
    { nodes: [{ ...draft.nodes[2], body: '{{issue.password}}' }] },
    { nodes: [{ ...draft.nodes[0], yes: null, jql: 'not a query' }] },
    { nodes: [{ id: 'a', kind: 'edit', field: 'summary', value: 1, next: null }] },
  ]
  for (const change of invalid) {
    const response = await anna.send('/rules', post({ ...draft, ...change }))
    assert.ok([403, 404, 422].includes(response.statusCode), response.body)
  }
  const { issue } = await create()
  const created = await rule()
  const url = path(created.id)
  assert.equal(created.service_actor, true)
  assert.equal(created.actor_id, smoke.automation)
  assert.deepEqual((await anna.send(url)).json(), created)
  assert.deepEqual((await anna.send(request)).json().data, [created])
  assert.equal((await ivan.send(url)).statusCode, 404)
  assert.equal((await south.send(url)).statusCode, 404)
  assert.equal((await anna.send(url + '/runs', post({ issue_id: issue.id }))).statusCode, 409)
  const preview = await anna.send(url + '/simulate', {
    method: 'POST',
    noKey: true,
    body: { issue_id: issue.id },
  })
  assert.equal(preview.statusCode, 200, preview.body)
  assert.deepEqual(
    preview.json().steps.map((s: { detail: string }) => s.detail),
    ['MATCH', 'ASSIGN', 'ADD_COMMENT'],
  )
  assert.equal((await anna.send('/issues/' + issue.id)).json().assignee_id, null)
  assert.equal((await anna.send('/issues/' + issue.id + '/comments')).json().data.length, 0)
  const edit = patch({ name: 'Другая редакция' })
  const changed = await anna.send(url, edit)
  assert.equal(changed.statusCode, 200, changed.body)
  assert.equal(changed.json().revision, 2)
  assert.equal((await anna.send(url, patch({ name: 'Конкурент' }))).statusCode, 412)
  assert.deepEqual((await anna.send(url, edit)).json(), changed.json())
  assert.equal((await anna.send(url + '/publish', post({}, 1))).statusCode, 412)
  assert.equal((await anna.send(url + '/publish', post({}, 2))).statusCode, 200)
  const one = await create()
  const log = await anna.send(url + '/runs')
  assert.equal(log.statusCode, 200, log.body)
  assert.equal(log.json().data[0].issue_id, one.issue.id)
  assert.equal((await anna.send(url + '/disable', post({}, 3))).json().state, 'DISABLED')
  await create()
  assert.equal((await anna.send(url + '/runs')).json().data.length, 1)
  await withTenant(db, smoke.north, async (tx) => {
    const revisions = await tx.selectFrom('rule_versions').selectAll().orderBy('revision').execute()
    assert.deepEqual(
      revisions.map((row) => row.definition.name),
      [draft.name, 'Другая редакция'],
    )
  })
  await withTenant(db, smoke.south, async (tx) =>
    assert.deepEqual(await tx.selectFrom('rule_runs').selectAll().execute(), []),
  )
})

async function drain(db: Db, at?: Date) {
  for (let i = 0; i < 30; i++) {
    const n = await processRules(db, at ?? new Date())
    if (n === 0) return
  }
  assert.fail('Обработчик правил не завершил очередь')
}
async function log(anna: Browser, id: string) {
  const response = await anna.send(path(id) + '/runs')
  assert.equal(response.statusCode, 200, response.body)
  return response.json<{ data: RuleRun[] }>().data
}
async function run(anna: Browser, id: string) {
  const response = await anna.send('/runs/' + id)
  assert.equal(response.statusCode, 200, response.body)
  return response.json<RuleRun>()
}
const subject = { tenant_id: smoke.north, user_id: smoke.anna, trace_id: randomUUID() }

test('X1-01 X1-02 X1-04 X1-05 Q2-01 AC-X1-01: повтор события оплаты, параллельные обработчики и восстановление после отзыва права комментирования', async (t) => {
  const { db, config, anna, create, publish, login } = await setup(t)
  const rule = await publish()
  const { issue, action } = await create()
  const duplicate = await anna.send(project + '/issues', action)
  assert.deepEqual(duplicate.json(), issue)
  const { issue: assigned } = await create({ assignee_id: smoke.anna })
  await Promise.all([processRules(db), processRules(db), processRules(db)])
  await drain(db)
  const history = await log(anna, rule.id)
  assert.equal(history.length, 2)
  const first = await run(anna, history.find((r) => r.issue_id === issue.id)!.id)
  assert.equal(first.actions, 2, JSON.stringify(first))
  assert.equal(first.state, 'SUCCEEDED')
  assert.deepEqual(
    first.steps.map((s) => s.detail),
    ['MATCH', 'ASSIGN', 'ADD_COMMENT'],
  )
  const skipped = await run(anna, history.find((r) => r.issue_id === assigned.id)!.id)
  assert.equal(skipped.actions, 0)
  assert.equal(skipped.steps[0]!.state, 'SKIPPED')
  const comments = async (id: string) => (await anna.send('/issues/' + id + '/comments')).json().data
  const items = await comments(issue.id)
  assert.equal(items.length, 1)
  assert.equal(items[0].author.id, smoke.automation)
  assert.equal(items[0].body, 'Назначен ответственный по SHOP-42')
  assert.equal((await comments(assigned.id)).length, 0)
  const actionPath = project + '/permission-scheme'
  const scheme = (await anna.send(actionPath)).json<PermissionScheme>()
  const revoke = async (enabled: boolean, version: number) => {
    const response = await anna.send(actionPath, {
      method: 'PUT',
      version,
      body: {
        bindings: scheme.bindings,
        grants: scheme.grants.filter((g) => enabled || g.action !== 'comment.shared'),
      },
    })
    assert.equal(response.statusCode, 200, response.body)
  }
  const delayed = await create()
  await revoke(false, scheme.version)
  await seedIssues(db, config)
  await drain(db)
  const failed = await run(anna, (await log(anna, rule.id))[0]!.id)
  assert.equal(failed.state, 'FAILED')
  assert.equal(failed.error_code, 'FORBIDDEN')
  assert.equal(failed.actions, 1)
  assert.equal(failed.steps[2]!.state, 'FAILED')
  const delayedPath = '/issues/' + delayed.issue.id
  const partial = (await anna.send(delayedPath)).json<IssueDetail>()
  assert.equal(partial.assignee_id, smoke.ivan)
  assert.equal(partial.version, 2)
  assert.equal((await comments(delayed.issue.id)).length, 0)
  await revoke(true, scheme.version + 1)
  const retry = '/runs/' + failed.id + '/retry'
  assert.equal((await anna.send(retry, post({}, 1))).statusCode, 412)
  const attempt = post({}, failed.version)
  const accepted = await anna.send(retry, attempt)
  assert.equal(accepted.statusCode, 202, accepted.body)
  assert.deepEqual((await anna.send(retry, attempt)).json(), accepted.json())
  await drain(db)
  const resumed = await run(anna, failed.id)
  assert.equal(resumed.state, 'SUCCEEDED')
  assert.equal(resumed.actions, 2)
  assert.deepEqual(
    resumed.steps.map((s) => s.state),
    ['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED'],
  )
  assert.equal((await comments(delayed.issue.id)).length, 1)
  assert.equal((await anna.send(delayedPath)).json().version, 2)
  assert.equal((await anna.send(retry, post({}, resumed.version))).statusCode, 409)
  const ivan = await login('ivan@north.test')
  assert.equal((await ivan.send('/runs/' + failed.id)).statusCode, 404)
  const paged = await anna.send(path(rule.id) + '/runs?limit=1')
  assert.equal(paged.json().data.length, 1)
  const next = await anna.send(
    path(rule.id) + '/runs?limit=1&cursor=' + encodeURIComponent(paged.json().next_cursor),
  )
  assert.notEqual(next.json().data[0].id, paged.json().data[0].id)
})

test('X1-02 X1-03 X1-04 AC-X1-02: планировщик объединяет пропущенные понедельники, сохраняет выборку и уведомляет один раз о каждой просрочке', async (t) => {
  const { db, anna, create, rule, login } = await setup(t)
  const assigned = (await create({ due_date: '2027-03-14', assignee_id: smoke.ivan })).issue
  const unassigned = (await create({ due_date: '2027-03-13' })).issue
  await create({ due_date: '2027-03-15' })
  await create()
  const draft = await rule({
    name: 'По понедельникам',
    scope,
    trigger: {
      event: 'schedule',
      time_zone: 'Europe/Moscow',
      time: '09:00',
      days: [1],
      jql: 'due < startOfDay() AND statusCategory != Done',
    },
    nodes: [
      {
        id: 'test',
        kind: 'condition',
        condition: { kind: 'field', field: 'assignee_id', operator: 'EMPTY' },
        yes: 'coordinator',
        no: 'assignee',
      },
      {
        id: 'coordinator',
        kind: 'notify',
        user_id: smoke.anna,
        body: 'Нужен ответственный за {{issue.key}}',
        next: null,
      },
      { id: 'assignee', kind: 'notify', body: 'Задерживается {{issue.key}}', next: null },
    ],
  })
  await asMember(db, subject, (tx, ctx) =>
    setRuleState(tx, ctx, draft.id, true, draft.version, new Date('2027-02-28T15:00:00Z')),
  )
  const now = new Date('2027-03-15T06:00:00Z')
  const enqueue = () => withTenant(db, smoke.north, (tx) => scheduleOne(tx, now))
  const jobs = await Promise.all([enqueue(), enqueue(), enqueue()])
  assert.equal(jobs.filter(Boolean).length, 1)
  await create({ due_date: '2027-03-02', assignee_id: smoke.ivan })
  await drain(db, now)
  assert.equal(await processRules(db, now), 0)
  const logs = await log(anna, draft.id)
  assert.equal(logs.length, 1)
  const dispatched = await run(anna, logs[0]!.id)
  assert.equal(dispatched.scheduled_at, now.toISOString())
  assert.equal(dispatched.missed_from, '2027-03-01T06:00:00.000Z')
  assert.equal(dispatched.actions, 2, JSON.stringify(dispatched))
  assert.equal(dispatched.state, 'SUCCEEDED')
  const inbox = async (user: Browser) =>
    (await user.send('/notifications'))
      .json<{ data: { message?: string; issue: { id: string } }[] }>()
      .data.filter((n) => !!n.message)
  const ivan = await login('ivan@north.test')
  assert.deepEqual(
    (await inbox(anna)).map((n) => n.issue.id),
    [unassigned.id],
  )
  assert.deepEqual(
    (await inbox(ivan)).map((n) => n.issue.id),
    [assigned.id],
  )
  assert.equal((await inbox(ivan))[0]?.message, 'Задерживается SHOP-42')
  assert.equal(await enqueue(), false)
})

test('X1-05 AC-X1-03: причинная цепочка А → Б → А останавливается с безопасным кодом, каскадные вызовы требуют разрешения', async (t) => {
  const { db, anna, create, publish } = await setup(t)
  const { issue } = await create()
  const a = await publish({
    name: 'A',
    scope,
    allow_chaining: true,
    trigger: { event: 'issue.updated' },
    nodes: [
      { id: 'one', kind: 'comment', body: 'Проверить {{issue.key}}', visibility: 'SHARED', next: null },
    ],
  })
  const b = await publish({
    name: 'B',
    scope,
    allow_chaining: true,
    trigger: { event: 'comment.created' },
    nodes: [{ id: 'two', kind: 'edit', field: 'flagged', value: true, next: null }],
  })
  const ignored = await publish({
    name: 'C',
    scope,
    trigger: { event: 'comment.created' },
    nodes: [{ id: 'three', kind: 'edit', field: 'summary', value: 'Не менять', next: null }],
  })
  const response = await anna.send('/issues/' + issue.id, patch({ summary: 'Исправить чек' }))
  assert.equal(response.statusCode, 200, response.body)
  await drain(db)
  const first = await log(anna, a.id)
  assert.equal(first.length, 2, JSON.stringify(first))
  assert.equal(first[0]?.state, 'STOPPED')
  assert.equal(first[0]?.error_code, 'RULE_CYCLE')
  assert.equal(first[1]?.state, 'SUCCEEDED')
  assert.equal((await log(anna, b.id))[0]?.state, 'SUCCEEDED')
  assert.equal((await log(anna, ignored.id)).length, 0)
  const changed = (await anna.send('/issues/' + issue.id)).json<IssueDetail>()
  assert.equal(changed.flagged, true)
  assert.equal(changed.summary, 'Исправить чек')
  assert.equal(await processRules(db), 0)
})

async function subtask(anna: Browser) {
  const detail = (await anna.send(project)).json<ProjectDetail>()
  return detail.types.find((t) => t.level === -1)!.id
}
const series: RecurrenceInput = {
  anchor_date: '2027-01-31',
  time: '09:00',
  time_zone: 'Europe/Moscow',
  frequency: 'MONTH',
  interval: 1,
  mode: 'CALENDAR',
  end_date: null,
  shift_dates: true,
  include_children: true,
  paused: false,
}
const repeat = (id: string) => '/issues/' + id + '/recurrence'
const put = (body: unknown, version: number) => ({ method: 'PUT' as const, body, version, key: randomUUID() })
async function changeStatus(anna: Browser, id: string, code: string) {
  const prefix = '/issues/' + id
  const transitions = (await anna.send(prefix + '/transitions')).json<{ data: Transition[] }>().data
  const transition = transitions.find((t) => t.to_status.code === code)
  assert.ok(transition)
  const version = (await anna.send(prefix)).json().version
  const result = await anna.send(
    prefix + '/transitions',
    post(
      { transition_id: transition.id, fields: code === 'DONE' ? { resolution_id: p.fixed } : {} },
      version,
    ),
  )
  assert.equal(result.statusCode, 200, result.body)
  return result.json<IssueDetail>()
}

test('X1-06 AC-X1-03: 31 января, 28 февраля и 31 марта сохраняют дерево и смещение дат без повторных копий, связей и комментариев', async (t) => {
  const { db, anna, create, login } = await setup(t)
  const { issue } = await create({
    start_date: '2027-01-30',
    due_date: '2027-02-02',
    assignee_id: smoke.ivan,
    points: 3,
  })
  await create({
    type_id: await subtask(anna),
    parent_id: issue.id,
    summary: 'Подзадача',
    due_date: '2027-02-01',
  })
  const peer = (await create()).issue
  const link = await anna.send(
    '/issues/' + issue.id + '/links',
    post({ target_id: peer.id, kind: 'RELATES' }, 1),
  )
  assert.equal(link.statusCode, 201, link.body)
  await anna.send('/issues/' + issue.id + '/comments', post({ visibility: 'SHARED', body: 'Оригинал' }))
  const moved = await changeStatus(anna, issue.id, 'DOING')
  const url = repeat(issue.id)
  const elena = await login('elena@north.test')
  assert.deepEqual((await anna.send(url)).json(), { recurrence: null })
  assert.equal((await elena.send(url, put(series, moved.version))).statusCode, 403)
  assert.equal(
    (await anna.send(url, put({ ...series, end_date: '2027-01-30' }, moved.version))).statusCode,
    422,
  )
  const configured = await asMember(db, subject, (tx, ctx) =>
    setRecurrence(tx, ctx, issue.id, series, moved.version, new Date('2027-01-31T06:00:00Z')),
  )
  assert.equal(configured.next_at, '2027-02-28T06:00:00.000Z')
  const due = new Date(configured.next_at!)
  await Promise.all([processRules(db, due), processRules(db, due)])
  assert.equal(await processRules(db, due), 0)
  const receipts = () =>
    withTenant(db, smoke.north, (tx) =>
      tx.selectFrom('rule_occurrences').selectAll().orderBy('scheduled_at').execute(),
    )
  const first = await receipts()
  assert.equal(first.length, 1)
  const clone = (await anna.send('/issues/' + first[0]!.issue_id)).json<IssueDetail>()
  assert.equal(clone.summary, issue.summary)
  assert.equal(clone.status.code, 'TODO')
  assert.equal(clone.start_date, '2027-02-27')
  assert.equal(clone.due_date, '2027-03-02')
  assert.equal(clone.assignee_id, smoke.ivan)
  assert.equal(clone.points, 3)
  assert.deepEqual(clone.links, [])
  assert.equal(clone.vote_count, 0)
  assert.equal((await anna.send('/issues/' + clone.id + '/comments')).json().data.length, 0)
  assert.equal((await anna.send('/issues/' + clone.id + '/history')).json().data.length, 1)
  assert.equal(clone.children.length, 1)
  const child = (await anna.send('/issues/' + clone.children[0]!.id)).json<IssueDetail>()
  assert.equal(child.parent_id, clone.id)
  assert.equal(child.due_date, '2027-03-01')
  const recurrence = (await anna.send(url)).json<{ recurrence: Recurrence }>().recurrence
  assert.equal(recurrence.next_at, '2027-03-31T06:00:00.000Z')
  await drain(db, new Date(recurrence.next_at!))
  const copies = await receipts()
  assert.equal(copies.length, 2)
  const march = (await anna.send('/issues/' + copies[1]!.issue_id)).json<IssueDetail>()
  assert.equal(march.due_date, '2027-04-02')
  const pause = put({ ...series, paused: true }, recurrence.version)
  assert.equal((await anna.send(url, put(series, moved.version))).statusCode, 412)
  const paused = await anna.send(url, pause)
  assert.equal(paused.statusCode, 200, paused.body)
  assert.deepEqual((await anna.send(url, pause)).json(), paused.json())
  assert.equal(paused.json().next_at, null)
  assert.equal(await processRules(db, new Date('2028-01-01T10:00:00Z')), 0)
  const remove = { method: 'DELETE' as const, key: randomUUID(), version: paused.json().version }
  assert.equal((await anna.send(url, remove)).statusCode, 204)
  assert.equal((await anna.send(url, remove)).statusCode, 204)
  assert.equal(
    (await anna.send(url, { ...remove, key: randomUUID(), version: remove.version + 1 })).statusCode,
    404,
  )
  assert.equal((await anna.send(url)).json().recurrence, null)
  assert.equal((await receipts()).length, 2)
})

test('X1-02 X1-06: завершение порождает одну копию, следующее завершение ожидается от копии, отзыв прав приостанавливает серию', async (t) => {
  const { db, anna, create } = await setup(t)
  const { issue } = await create({ start_date: '2026-01-01', due_date: '2026-01-03' })
  const url = repeat(issue.id)
  const input = {
    ...series,
    mode: 'COMPLETION',
    frequency: 'DAY',
    anchor_date: '2026-01-01',
    shift_dates: false,
  }
  const settings = await anna.send(url, put(input, 1))
  assert.equal(settings.statusCode, 200, settings.body)
  assert.equal(settings.json().next_at, null)
  for (const target of ['DOING', 'REVIEW', 'DONE']) await changeStatus(anna, issue.id, target)
  const next = (await anna.send(url)).json().recurrence.next_at
  assert.ok(next)
  const due = new Date(next)
  assert.equal(await processRules(db, new Date(+due - 1)), 1)
  assert.equal(await processRules(db, new Date(+due - 1)), 0)
  await Promise.all([processRules(db, due), processRules(db, due)])
  assert.equal((await anna.send(url)).json().recurrence.next_at, null)
  const entries = () =>
    withTenant(db, smoke.north, (tx) => tx.selectFrom('rule_occurrences').selectAll().execute())
  const copies = await entries()
  assert.equal(copies.length, 1)
  assert.ok(copies[0]!.completion_id)
  const copyId = copies[0]!.issue_id
  assert.equal((await anna.send('/issues/' + copyId)).json().due_date, '2026-01-03')
  await changeStatus(anna, issue.id, 'TODO')
  for (const code of ['DOING', 'REVIEW', 'DONE']) await changeStatus(anna, issue.id, code)
  assert.equal(await processRules(db, new Date(+due + 5 * 86400000)), 0)
  for (const code of ['DOING', 'REVIEW', 'DONE']) await changeStatus(anna, copyId, code)
  assert.ok((await anna.send(url)).json().recurrence.next_at)
  const policy = (await anna.send(project + '/permission-scheme')).json<PermissionScheme>()
  const revoke = await anna.send(
    project + '/permission-scheme',
    put(
      {
        bindings: policy.bindings,
        grants: [
          ...policy.grants,
          { action: 'issue.create', effect: 'DENY', subject: { user_id: smoke.anna } },
        ],
      },
      policy.version,
    ),
  )
  assert.equal(revoke.statusCode, 200, revoke.body)
  await drain(db, new Date(+due + 10 * 86400000))
  assert.equal((await entries()).length, 1)
  assert.equal((await anna.send(url)).json().recurrence.paused, true)
})

test('X1-01 X1-03 X1-04 X1-05: вложенные условия, роли, запросы, порядок ветвей, переходы, создание и переменные исходной задачи', async (t) => {
  const { db, anna, create, publish, rule } = await setup(t)
  const { issue } = await create({ due_date: '2027-01-31', assignee_id: smoke.ivan })
  const type_id = await subtask(anna)
  const first = (await create({ type_id, parent_id: issue.id, summary: 'Первая' })).issue
  const second = (await create({ type_id, parent_id: issue.id, summary: 'Вторая' })).issue
  const peer = (await create()).issue
  assert.equal(
    (await anna.send('/issues/' + issue.id + '/links', post({ target_id: peer.id, kind: 'BLOCKS' }, 1)))
      .statusCode,
    201,
  )
  const target = (await anna.send('/issues/' + issue.id + '/transitions'))
    .json<{ data: Transition[] }>()
    .data.find((t) => t.to_status.code === 'DOING')!
  const definition: RuleDraft = {
    scope,
    actor_id: smoke.anna,
    name: 'Работа с дочерними',
    trigger: { event: 'manual' },
    nodes: [
      {
        id: 'check',
        kind: 'condition',
        yes: 'children',
        no: null,
        condition: {
          kind: 'and',
          items: [
            { kind: 'role', role: 'member', subject: 'ASSIGNEE' },
            { kind: 'related', target: 'CHILDREN', jql: 'parent = SHOP-42' },
            { kind: 'not', items: [{ kind: 'field', field: 'assignee_id', operator: 'EMPTY' }] },
            {
              kind: 'or',
              items: [
                { kind: 'field', field: 'flagged', operator: 'EQ', value: true },
                { kind: 'jql', jql: 'project = SHOP' },
              ],
            },
          ],
        },
      },
      { id: 'children', kind: 'branch', target: 'CHILDREN', start: 'name', next: 'peers' },
      {
        id: 'name',
        kind: 'edit',
        field: 'summary',
        value: '{{triggerIssue.key}} — {{issue.key}}',
        next: 'parent',
      },
      { id: 'parent', kind: 'branch', target: 'PARENT', start: 'mark', next: null },
      {
        id: 'mark',
        kind: 'comment',
        visibility: 'SHARED',
        body: 'Проверено {{issue.children.length}}',
        next: null,
      },
      { id: 'peers', kind: 'branch', target: 'LINKS', start: 'flag', next: 'move' },
      { id: 'flag', kind: 'edit', field: 'flagged', value: true, next: null },
      { id: 'move', kind: 'transition', transition_code: target.code, next: 'create' },
      {
        id: 'create',
        kind: 'create',
        type_id: p.bug,
        summary: 'После {{issue.key}} до {{issue.due_date.plusDays(2)}}',
        next: null,
      },
    ],
  }
  const published = await publish(definition)
  const url = path(published.id)
  const manual = post({ issue_id: issue.id })
  const handle = await anna.send(url + '/runs', manual)
  assert.equal(handle.statusCode, 202, handle.body)
  assert.deepEqual((await anna.send(url + '/runs', manual)).json(), handle.json())
  const after = await anna.send(url, patch({ nodes: [draft.nodes[2]] }, published.version))
  assert.equal(after.statusCode, 200, after.body)
  assert.equal(after.json().revision, 2)
  await drain(db)
  const result = await run(anna, handle.json().job_id)
  assert.equal(result.state, 'SUCCEEDED', JSON.stringify(result))
  assert.equal(result.revision, 1)
  assert.equal(result.actions, 7)
  assert.deepEqual(
    result.steps.filter((s) => s.node_id === 'name').map((s) => s.issue_id),
    [first.id, second.id].sort(),
  )
  for (const child of [first, second]) {
    const updated = (await anna.send('/issues/' + child.id)).json<IssueDetail>()
    assert.equal(updated.summary, 'SHOP-42 — ' + child.key)
  }
  assert.equal((await anna.send('/issues/' + issue.id + '/comments')).json().data.length, 2)
  assert.equal((await anna.send('/issues/' + issue.id)).json().status.code, 'DOING')
  assert.equal((await anna.send('/issues/' + peer.id)).json().flagged, true)
  assert.equal((await anna.send('/issues/by-key/SHOP-46')).json().summary, 'После SHOP-42 до 2027-02-02')
  const tenantRule = await rule({
    scope: { kind: 'TENANT' },
    scope_confirmed: true,
    actor_id: smoke.anna,
    name: 'Организация',
    trigger: { event: 'manual' },
    nodes: [{ id: 'a', kind: 'transition', transition_id: target.id, next: null }],
  })
  assert.equal(tenantRule.scope.kind, 'TENANT')
  const page = (await anna.send('/rules?project_id=' + p.north + '&limit=1')).json()
  assert.ok(page.has_more)
  const next = await anna.send(
    '/rules?project_id=' + p.north + '&limit=1&cursor=' + encodeURIComponent(page.next_cursor),
  )
  assert.equal(next.json().has_more, false)
})

test('X1-02 X1-04: входящий вебхук создаёт задачу без идентификатора цели и не видит другие организации', async (t) => {
  const { db, anna, publish } = await setup(t)
  const webhook = await publish({
    scope,
    actor_id: smoke.anna,
    name: 'Заявки',
    trigger: { event: 'webhook.received' },
    nodes: [{ id: 'create', kind: 'create', summary: 'Входящая заявка', type_id: p.bug, next: null }],
  })
  const send = (project_id: string) =>
    withTenant(db, smoke.north, (tx) =>
      emitEvent(tx, {
        tenant_id: smoke.north,
        actor_id: smoke.anna,
        aggregate_type: 'connection',
        aggregate_id: randomUUID(),
        aggregate_version: 1,
        event_type: 'hook.received',
        correlation_id: randomUUID(),
        payload: { project_id },
      }),
    )
  await send(p.south)
  await send(p.north)
  await drain(db)
  const history = await log(anna, webhook.id)
  assert.equal(history.length, 1)
  assert.equal(history[0]?.actions, 1)
  assert.equal((await anna.send('/issues/by-key/SHOP-42')).json().summary, 'Входящая заявка')
})

test('X1-04 X1-05 X2-02 A2-08: внешняя доставка остаётся единственной, сохраняет успешные шаги и блокирует повтор UNKNOWN до сверки', async (t) => {
  const { db, config, anna, create, publish } = await setup(t)
  config.INTEGRATION_ALLOWED_HOSTS = 'hooks.example.org'
  const connected = await anna.send(
    '/connections',
    post({
      name: 'Доставка правила',
      provider: 'WEBHOOK',
      external_account: 'automation',
      scopes: ['read', 'send'],
      endpoint: 'https://hooks.example.org/notify',
      project_ids: [p.north],
    }),
  )
  assert.equal(connected.statusCode, 201)
  const connection_id = connected.json().id
  const { issue } = await create()
  const rule = await publish({
    name: 'Состояние доставки',
    scope,
    trigger: { event: 'manual' },
    nodes: [
      { id: 'local', kind: 'comment', visibility: 'SHARED', body: 'Начало', next: 'request' },
      { id: 'request', kind: 'http', connection_id, body: 'Обработка {{issue.key}}', next: 'finish' },
      { id: 'finish', kind: 'comment', visibility: 'SHARED', body: 'Завершено', next: null },
    ],
  })
  const url = path(rule.id),
    selection = { issue_id: issue.id }
  const preview = await anna.send(url + '/simulate', post(selection))
  assert.equal(preview.statusCode, 200)
  assert.equal(preview.json().steps[1].detail, 'HTTP_READY')
  const deliveries = () =>
    withTenant(db, smoke.north, (tx) =>
      tx
        .selectFrom('integration_dispatches')
        .select(['delivery_id', 'body'])
        .where('connection_id', '=', connection_id)
        .execute(),
    )
  assert.deepEqual(await deliveries(), [])
  const started = await anna.send(url + '/runs', post(selection))
  assert.equal(started.statusCode, 202)
  const id = started.json().job_id
  const at = (s: number) => new Date(origin + s * 1000)
  const origin = Date.now() + 1000
  const send = (transport: HookTransport) =>
    drainOnce(db, {
      tenantId: smoke.north,
      maxPerTenant: 100,
      handlers: integrationHandlers(db, config, transport),
    })
  const retry = (version: number) => anna.send('/runs/' + id + '/retry', post({}, version))
  await drain(db, at(0))
  const [dispatch] = await deliveries()
  assert.ok(dispatch)
  assert.deepEqual(dispatch.body, { message: 'Обработка SHOP-42' })
  const waiting = await run(anna, id)
  assert.equal(waiting.actions, 1)
  assert.equal(waiting.steps[1]?.state, 'WAITING')
  await processRules(db, at(2))
  assert.equal((await run(anna, id)).state, 'RUNNING')
  await send(async () => ({ status: 302 }))
  await processRules(db, at(4))
  const failed = await run(anna, id)
  assert.equal(failed.state, 'FAILED')
  assert.equal(failed.actions, 1)
  assert.equal((await retry(failed.version)).statusCode, 202)
  await processRules(db, at(6))
  await send(async () => {
    throw new Error('connection lost')
  })
  await processRules(db, at(8))
  const unknown = await run(anna, id)
  assert.equal(unknown.state, 'UNKNOWN', JSON.stringify(unknown))
  assert.equal((await retry(unknown.version)).statusCode, 409)
  await resolveDelivery(db, subject, dispatch.delivery_id, 'confirmed-not-delivered')
  await send(async () => ({ status: 204 }))
  assert.equal((await retry(unknown.version)).statusCode, 202)
  await drain(db, at(10))
  const done = await run(anna, id)
  assert.equal(done.state, 'SUCCEEDED', JSON.stringify(done))
  assert.equal(done.actions, 3)
  assert.deepEqual(
    done.steps.map((s) => s.detail),
    ['ADD_COMMENT', 'HTTP_SUCCEEDED', 'ADD_COMMENT'],
  )
  assert.deepEqual(await deliveries(), [dispatch])
  const comments = (await anna.send('/issues/' + issue.id + '/comments')).json<{ data: { body: string }[] }>()
  assert.deepEqual(comments.data.map((c) => c.body).sort(), ['Завершено', 'Начало'])
})

test('X1-02 X1-04 X1-05: публикация выпуска использует зафиксированный снимок, событие поставки обрабатывается один раз', async (t) => {
  const { db, anna, publish, create } = await setup(t)
  const releaseRule = await publish({
    name: 'Оповестить о выпуске',
    scope,
    trigger: { event: 'release.published' },
    nodes: [{ id: 'a', kind: 'comment', visibility: 'SHARED', body: 'Выпущено {{issue.key}}', next: null }],
  })
  const deliveryRule = await publish({
    name: 'Сборка',
    scope,
    trigger: { event: 'delivery.received' },
    nodes: [{ id: 'b', kind: 'edit', field: 'flagged', value: true, next: null }],
  })
  const releaseCreated = await anna.send(
    project + '/releases',
    post({ name: '2.2', target_date: '2027-01-03' }),
  )
  assert.equal(releaseCreated.statusCode, 201, releaseCreated.body)
  const releaseId = releaseCreated.json().id
  const release = '/releases/' + releaseId
  const issue = (await create()).issue
  const outside = (await create()).issue
  assert.equal(
    (await anna.send('/issues/' + issue.id + '/releases', put({ fix_ids: [releaseId], affects_ids: [] }, 1)))
      .statusCode,
    200,
  )
  const review = (await anna.send(release + '/readiness')).json()
  const accepted = await anna.send(
    release + '/publish',
    post(
      {
        preview_token: review.preview_token,
        acknowledged_ids: review.warnings.map((w: { id: string }) => w.id),
        open_policy: 'KEEP',
        reason: 'Тестовый выпуск',
      },
      2,
    ),
  )
  assert.equal(accepted.statusCode, 200, accepted.body)
  await withTenant(db, smoke.north, (tx) =>
    emitEvent(tx, {
      tenant_id: smoke.north,
      aggregate_type: 'dev_object',
      aggregate_id: randomUUID(),
      aggregate_version: 1,
      actor_id: smoke.anna,
      event_type: 'delivery.received',
      correlation_id: randomUUID(),
      payload: { project_id: p.north, issue_id: outside.id },
    }),
  )
  const policyPath = project + '/permission-scheme'
  const policy = (await anna.send(policyPath)).json<PermissionScheme>()
  const change = async (revoke: boolean) => {
    const grants = policy.grants.filter((g) => !revoke || g.action !== 'comment.shared')
    const response = await anna.send(
      policyPath,
      put({ bindings: policy.bindings, grants }, policy.version + (revoke ? 0 : 1)),
    )
    assert.equal(response.statusCode, 200, response.body)
  }
  await change(true)
  await drain(db)
  const failed = await run(anna, (await log(anna, releaseRule.id))[0]!.id)
  assert.equal(failed.state, 'FAILED')
  assert.equal(failed.steps[0]!.issue_id, issue.id)
  assert.equal(failed.steps[0]!.detail, 'FORBIDDEN')
  await withTenant(db, smoke.north, async (tx) => {
    const targets = await tx
      .selectFrom('rule_targets')
      .where('run_id', '=', failed.id)
      .select('issue_id')
      .execute()
    assert.deepEqual(targets, [{ issue_id: issue.id }])
  })
  await change(false)
  const retried = await anna.send('/runs/' + failed.id + '/retry', post({}, failed.version))
  assert.equal(retried.statusCode, 202, retried.body)
  await drain(db)
  for (const id of [releaseRule.id, deliveryRule.id]) {
    const history = await log(anna, id)
    assert.equal(history.length, 1)
    assert.equal(history[0]?.actions, 1, JSON.stringify(history))
  }
  assert.equal((await anna.send('/issues/' + issue.id + '/comments')).json().data.length, 1)
  assert.equal((await anna.send('/issues/' + outside.id + '/comments')).json().data.length, 0)
  assert.equal((await anna.send('/issues/' + outside.id)).json().flagged, true)
})

test('X1-03 X1-05 B1-05: смена видимости поля останавливает шаг без записи его значения в журнал или комментарий', async (t) => {
  const { db, anna, publish, create, login, logs } = await setup(t)
  const ivan = await login('ivan@north.test')
  const screens = ['CREATE', 'VIEW', 'EDIT'].map((operation, position) => ({
    operation,
    position,
    required: false,
  }))
  const field = await anna.send(
    project + '/fields',
    post({
      name: 'Номер расчёта',
      kind: 'TEXT',
      options: [],
      contexts: [{ project_id: null, type_id: null, default_value: null, screens }],
      read_roles: ['project_admin', 'member', 'viewer'],
      write_roles: ['project_admin'],
    }),
  )
  assert.equal(field.statusCode, 201, field.body)
  const fieldId = field.json().id
  const hidden = 'скрытое значение'
  const { issue } = await create({ custom_fields: { [fieldId]: hidden } })
  const rule = await publish({
    name: 'Условие',
    scope,
    trigger: { event: 'manual' },
    nodes: [
      {
        id: 's',
        kind: 'comment',
        visibility: 'SHARED',
        body: 'Номер {{issue.cf_' + fieldId + '}}',
        next: null,
      },
    ],
  })
  const delivery = await publish({
    name: 'Проверить поля у адресата',
    scope,
    actor_id: smoke.anna,
    trigger: { event: 'manual' },
    nodes: [
      {
        id: 'self',
        kind: 'notify',
        user_id: smoke.anna,
        body: 'Номер {{issue.cf_' + fieldId + '}}',
        next: 'other',
      },
      {
        id: 'other',
        kind: 'notify',
        user_id: smoke.ivan,
        body: 'Номер {{issue.cf_' + fieldId + '}}',
        next: null,
      },
    ],
  })
  const requested = await anna.send(path(delivery.id) + '/runs', post({ issue_id: issue.id }))
  await drain(db)
  assert.equal((await run(anna, requested.json().job_id)).actions, 2)
  for (const recipient of [anna, ivan]) {
    const inbox = await recipient.send('/notifications')
    assert.ok(inbox.body.includes(hidden), inbox.body)
  }
  const started = await anna.send(path(rule.id) + '/runs', post({ issue_id: issue.id }))
  const conceal = await anna.send(project + '/fields/' + fieldId, patch({ read_roles: ['project_admin'] }))
  assert.equal(conceal.statusCode, 200, conceal.body)
  assert.equal((await ivan.send('/notifications')).json().data.length, 0)
  assert.ok((await anna.send('/notifications')).body.includes(hidden))
  assert.ok(!JSON.stringify(logs).includes(hidden))
  await drain(db)
  const stopped = await run(anna, started.json().job_id)
  assert.equal(stopped.state, 'FAILED')
  assert.equal(stopped.error_code, 'FIELD_UNAVAILABLE')
  assert.doesNotMatch(JSON.stringify(stopped), /скрытое значение/)
  const preview = await anna.send(path(rule.id) + '/simulate', post({ issue_id: issue.id }))
  assert.equal(preview.json().steps[0].state, 'FAILED')
  assert.doesNotMatch(preview.body, /скрытое значение/)
  assert.equal((await anna.send('/issues/' + issue.id + '/comments')).json().data.length, 0)
  const invalid = await anna.send(path(rule.id), patch({ name: 'Не разрешать' }, rule.version))
  assert.equal(invalid.statusCode, 422)
  const restricted = await publish({
    name: 'Адресат не видит реквизиты',
    scope,
    actor_id: smoke.anna,
    trigger: { event: 'manual' },
    nodes: [
      {
        id: 'secret',
        kind: 'notify',
        body: 'Номер {{issue.cf_' + fieldId + '}}',
        user_id: smoke.ivan,
        next: null,
      },
    ],
  })
  const dispatch = await anna.send(path(restricted.id) + '/runs', post({ issue_id: issue.id }))
  await drain(db)
  const blocked = await run(anna, dispatch.json().job_id)
  assert.equal(blocked.error_code, 'FIELD_UNAVAILABLE')
  assert.equal(blocked.actions, 0)
  assert.doesNotMatch(JSON.stringify(blocked), /скрытое значение/)
})

test('X1-01 X1-04 X1-05: служебная запись ограничена новым проектом, лимиты команд, времени и ветвей останавливают запуск на последнем шаге', async (t) => {
  const { db, anna, publish } = await setup(t)
  const project = (
    await anna.send(
      '/projects',
      post({ key: 'RUL', name: 'Проверка лимитов', template: 'STANDARD', kind: 'SOFTWARE' }),
    )
  ).json<ProjectDetail>()
  const scope = { kind: 'PROJECT' as const, project_id: project.id }
  const starter = project.types.find((t) => t.level === 0)!
  const root = (
    await anna.send('/projects/' + project.id + '/issues', post({ summary: 'Лимит', type_id: starter.id }))
  ).json<IssueDetail>()
  const limited = await publish({
    name: 'Ограничение',
    scope,
    trigger: { event: 'manual' },
    nodes: [{ id: 'x', kind: 'comment', visibility: 'SHARED', body: 'Превышение', next: null }],
  })
  assert.ok(limited.service_actor)
  const actorId = limited.actor_id
  const rights = await anna.send('/permissions?project_id=' + project.id + '&user_id=' + actorId)
  assert.deepEqual(
    rights.json().permissions.sort(),
    [
      'project.view',
      'issue.create',
      'issue.edit',
      'issue.assign',
      'issue.transition',
      'issue.resolve',
      'issue.close',
      'comment.shared',
    ].sort(),
  )
  const start = async (id: string) => {
    const response = await anna.send(path(id) + '/runs', post({ issue_id: root.id }))
    assert.equal(response.statusCode, 202, response.body)
    return response.json().job_id as string
  }
  const commands = await start(limited.id)
  const expired = await start(limited.id)
  await withTenant(db, smoke.north, async (tx) => {
    await tx.updateTable('rule_runs').set({ actions: 1000 }).where('id', '=', commands).execute()
    await tx.updateTable('rule_runs').set({ elapsed_ms: 600000 }).where('id', '=', expired).execute()
    const service = await tx
      .selectFrom('users')
      .select(['password_hash', 'email_verified_at'])
      .where('id', '=', actorId)
      .executeTakeFirstOrThrow()
    assert.equal(service.password_hash, '!')
    assert.equal(service.email_verified_at, null)
    await sql`with copied as (insert into public.issues (tenant_id,project_id,key,type_id,status_id,summary,creator_id,reporter_id,priority_id,workflow_version_id,parent_id)
      select tenant_id,project_id,'RUL-'||n,${project.types.find((t) => t.level === -1)!.id}::uuid,status_id,summary,creator_id,reporter_id,priority_id,workflow_version_id,id
       from public.issues cross join generate_series(200,300) n where id=${root.id}::uuid returning tenant_id,id,key) insert into public.issue_keys(tenant_id,issue_id,key,is_current) select tenant_id,id,key,true from copied`.execute(
      tx,
    )
  })
  const branch = await publish({
    name: 'Копии',
    scope,
    trigger: { event: 'manual' },
    nodes: [
      { id: 'child', kind: 'branch', target: 'CHILDREN', start: 'add', next: null },
      ...limited.nodes.map((n) => ({ ...n, id: 'add' })),
    ],
  })
  const tooMany = await start(branch.id)
  assert.equal(branch.actor_id, actorId)
  const abort = new AbortController()
  abort.abort()
  assert.equal(await processRules(db, new Date(), abort.signal), 0)
  await drain(db)
  for (const id of [commands, expired, tooMany]) {
    const result = await run(anna, id)
    assert.equal(result.state, 'LIMIT_EXCEEDED', JSON.stringify(result))
    assert.equal(result.actions, id === commands ? 1000 : 0)
  }
  assert.equal((await anna.send('/issues/' + root.id + '/comments')).json().data.length, 0)
})

test('X1-01 B1-05: делегированный владелец не может выдать служебному пользователю право записи или заменить схему проекта', async (t) => {
  const { anna, login, db } = await setup(t)
  const ivan = await login('ivan@north.test')
  const project = (
    await anna.send(
      '/projects',
      post({ key: 'RDL', name: 'Делегирование', template: 'STANDARD', kind: 'SOFTWARE' }),
    )
  ).json<ProjectDetail>()
  const url = '/projects/' + project.id
  const policyUrl = url + '/permission-scheme'
  const subject = { user_id: smoke.ivan }
  const policy = await anna.send(
    policyUrl,
    put(
      {
        bindings: [{ role: 'viewer', subject }],
        grants: [{ action: 'automation.manage', subject, effect: 'ALLOW' }],
      },
      1,
    ),
  )
  assert.equal(policy.statusCode, 200, policy.body)
  const issue = (
    await anna.send(
      url + '/issues',
      post({ summary: 'Проект', type_id: project.types.find((t) => t.level === 0)!.id }),
    )
  ).json<IssueDetail>()
  const rule = await ivan.send(
    '/rules',
    post({
      scope: { kind: 'PROJECT', project_id: project.id },
      name: 'Делегат',
      trigger: { event: 'manual' },
      nodes: [{ id: 's', kind: 'comment', visibility: 'SHARED', body: 'Доступ', next: null }],
    }),
  )
  assert.equal(rule.statusCode, 201, rule.body)
  const { id, owner_id, actor_id, version } = rule.json<RuleDetail>()
  assert.equal(owner_id, smoke.ivan)
  assert.deepEqual((await anna.send(policyUrl)).json(), policy.json())
  const rights = await anna.send('/permissions?project_id=' + project.id + '&user_id=' + actor_id)
  assert.deepEqual(rights.json().permissions.sort(), ['issue.watch', 'project.view'])
  const publish = await ivan.send(path(id) + '/publish', post({}, version))
  assert.equal(publish.statusCode, 200, publish.body)
  const start = await ivan.send(path(id) + '/runs', post({ issue_id: issue.id }))
  assert.equal(start.statusCode, 202, start.body)
  await drain(db)
  const result = await run(ivan, start.json().job_id)
  assert.equal(result.error_code, 'FORBIDDEN')
  assert.equal(result.actions, 0)
})

test('X1-03 X1-04 X1-07 B1-05: после отзыва доступа к исходной задаче уведомление исчезает из ленты, SSE, почты и Push', async (t) => {
  const { db, anna, config, create, publish, login, logs } = await setup(t)
  const ivan = await login('ivan@north.test')
  const { publicKey, privateKey } = push.generateVAPIDKeys()
  Object.assign(config, { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey })
  const browser = {
    endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/' + randomUUID(),
    keys: { auth: randomBytes(16).toString('base64url'), p256dh: push.generateVAPIDKeys().publicKey },
  }
  assert.equal((await ivan.send('/push-subscription', post(browser))).statusCode, 201)
  const me = (await ivan.send('/api/v1/me')).json()
  const preferences = await ivan.send('/api/v1/me', patch({ preferences: { email: true } }, me.user.version))
  assert.equal(preferences.statusCode, 200, preferences.body)
  const secret = 'Номер закрытого заказа 1549'
  const source = (await create({ summary: secret })).issue
  const destination = (await create()).issue
  assert.equal(
    (
      await anna.send(
        '/issues/' + source.id + '/links',
        post({ target_id: destination.id, kind: 'BLOCKS' }, 1),
      )
    ).statusCode,
    201,
  )
  const common = {
    name: 'Проверить связанные',
    actor_id: smoke.anna,
    scope,
    trigger: { event: 'manual' as const },
  }
  const link = { id: 'link', kind: 'branch', target: 'LINKS', start: 'text', next: null } as const
  const notify = await publish({
    ...common,
    nodes: [
      link,
      {
        id: 'text',
        kind: 'notify',
        user_id: smoke.ivan,
        body: 'Обновление {{triggerIssue.summary}}',
        next: null,
      },
    ],
  })
  const start = async (rule: RuleDetail) => {
    const response = await anna.send(path(rule.id) + '/runs', post({ issue_id: source.id }))
    assert.equal(response.statusCode, 202, response.body)
    await drain(db)
    return run(anna, response.json().job_id)
  }
  assert.equal((await start(notify)).state, 'SUCCEEDED')
  const inbox = '/notifications?unread_only=true&limit=1'
  const before = (await ivan.send(inbox)).json()
  assert.equal(before.data[0].issue.id, destination.id)
  assert.ok(before.data[0].message.includes(secret))
  const id = before.data[0].id
  await withTenant(db, smoke.north, async (tx) => {
    const rows = await tx
      .selectFrom('notifications')
      .select('channel')
      .where('issue_id', '=', destination.id)
      .where('user_id', '=', smoke.ivan)
      .orderBy('channel')
      .execute()
    assert.deepEqual(
      rows.map((row) => row.channel),
      ['EMAIL', 'IN_APP', 'PUSH'],
    )
    const event = await tx
      .selectFrom('outbox_events')
      .select('payload')
      .where('event_type', '=', 'rule.notified')
      .executeTakeFirstOrThrow()
    assert.ok(!JSON.stringify(event.payload).includes(secret))
  })
  const level = await anna.send(
    project + '/security-levels',
    post({ name: 'Доступ администратора', members: [{ role: 'project_admin' }] }),
  )
  assert.equal(level.statusCode, 201, level.body)
  const url = '/issues/' + source.id
  const restrict = await anna.send(
    url,
    patch({ security_level_id: level.json().id }, (await anna.send(url)).json().version),
  )
  assert.equal(restrict.statusCode, 200, restrict.body)
  assert.equal((await ivan.send(url)).statusCode, 404)
  assert.equal((await ivan.send('/issues/' + destination.id)).statusCode, 200)
  const after = (await ivan.send(inbox)).json()
  assert.equal(after.data.length, 0)
  assert.equal(after.has_more, false)
  assert.equal((await ivan.send('/notifications/' + id, patch({ read: true }))).statusCode, 404)
  const sent: unknown[] = []
  const handlers = channelHandlers(
    db,
    config.WEB_ORIGIN,
    async (m) => {
      sent.push(m)
    },
    async (m) => {
      sent.push(m)
      return 204
    },
  )
  await drainOnce(db, { tenantId: smoke.north, maxPerTenant: 150, handlers })
  assert.deepEqual(sent, [])
  const batch = await asMember(db, { ...subject, user_id: smoke.ivan }, (tx, ctx) =>
    readSignals(tx, ctx, { offset: '0', revision: ctx.access_revision }),
  )
  assert.equal(batch.messages.filter((m) => m.signal.type.startsWith('notification.')).length, 0)
  assert.ok(!JSON.stringify([logs, batch, after]).includes(secret))
  const publishText = await publish({
    ...common,
    nodes: [
      link,
      { id: 'text', kind: 'comment', visibility: 'SHARED', body: '{{triggerIssue.summary}}', next: null },
    ],
  })
  const blocked = await start(publishText)
  assert.equal(blocked.error_code, 'FIELD_UNAVAILABLE')
  assert.equal(blocked.actions, 0)
  assert.equal((await ivan.send('/issues/' + destination.id + '/comments')).json().data.length, 0)
  assert.ok(!JSON.stringify([logs, blocked]).includes(secret))
})
