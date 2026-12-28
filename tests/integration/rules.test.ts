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

test('X1-01 X1-03 X1-05 A3-03: immutable scoped revisions, version conflicts, preview rollback, access and tenant isolation', async (t) => {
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
  assert.fail('Rule worker did not reach an idle state')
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

test('X1-01 X1-02 X1-04 X1-05 Q2-01 AC-X1-01: duplicate payment event, concurrent workers and recovery from revoked comment rights', async (t) => {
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

test('X1-02 X1-03 X1-04 AC-X1-02: schedule coalesces missed Mondays, holds original selection, exactly one notification per overdue task', async (t) => {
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

test('X1-05 AC-X1-03: causal chain A → B → A stops with a safe reason and ignores unapproved cascading', async (t) => {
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

test('X1-06 AC-X1-03: 31 January, 28 February and 31 March preserve day, tree, date offsets and fresh state with no links, comments or duplicate copies', async (t) => {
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

test('X1-02 X1-06: completion schedules the next copy exactly once, then waits for that copy and pauses when the actor loses rights', async (t) => {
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

test('X1-01 X1-03 X1-04 X1-05: nested conditions, role, query, deterministic branches, transition, creation and scoped trigger templates', async (t) => {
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

test('X1-02 X1-04: normalized incoming hooks can create an issue without a target, but cannot resolve a different tenant', async (t) => {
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
