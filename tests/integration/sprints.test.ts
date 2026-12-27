import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import type { IssueDetail, ProjectDetail, Transition } from '../../packages/contracts/src/types.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedProjects, smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { apiFixture, smoke, type Browser } from '../fixtures/api.js'

const project = '/projects/' + p.north
const post = (body: unknown, version?: number) => ({
  method: 'POST' as const,
  body,
  version,
  key: randomUUID(),
})
const patch = (body: unknown, version = 1) => ({ method: 'PATCH' as const, body, version, key: randomUUID() })
const members = (add_ids: string[], version = 1, extra: Record<string, unknown> = {}) => ({
  method: 'PUT' as const,
  version,
  body: { add_ids, remove_ids: [], ...extra },
  key: randomUUID(),
})
const dates = { starts_at: '2027-02-01T09:00:00Z', ends_at: '2027-02-15T09:00:00Z' }
const start = (version = 2) => post(dates, version)
const complete = (preview_token: string, version: number, destination: unknown = { kind: 'BACKLOG' }) =>
  post({ preview_token, destination }, version)
async function step(user: Browser, issue: IssueDetail, to: string) {
  const url = '/issues/' + issue.id + '/transitions'
  const tr = (await user.send(url)).json<{ data: Transition[] }>().data.find((t) => t.to_status.code === to)
  assert.ok(tr)
  const r = await user.send(
    url,
    post({ transition_id: tr.id, fields: to === 'DONE' ? { resolution_id: p.fixed } : {} }, issue.version),
  )
  assert.equal(r.statusCode, 200, r.body)
  return r.json<IssueDetail>()
}
async function finish(user: Browser, issue: IssueDetail) {
  for (const code of ['DOING', 'REVIEW', 'DONE']) issue = await step(user, issue, code)
  return issue
}
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const info = (await anna.send(project)).json<ProjectDetail>()
  const statuses = (category: string) => info.statuses.filter((s) => s.category === category).map((s) => s.id)
  const config = {
    name: 'Сборка продукта',
    kind: 'SCRUM',
    project_id: p.north,
    columns: ['TODO', 'IN_PROGRESS', 'DONE'].map((name) => ({ name, status_ids: statuses(name) })),
  }
  const make = async (extra: Record<string, unknown> = {}) => {
    const r = await anna.send('/boards', post({ ...config, ...extra }))
    assert.equal(r.statusCode, 201, r.body)
    return r.json<{ id: string }>().id
  }
  const board = await make()
  const add = async (summary: string, points: number | null = null, extra: Record<string, unknown> = {}) => {
    const r = await anna.send(project + '/issues', post({ type_id: p.bug, summary, points, ...extra }))
    assert.equal(r.statusCode, 201, r.body)
    return r.json<IssueDetail>()
  }
  const plan = async (name: string, board_id = board) => {
    const r = await anna.send('/sprints', post({ board_id, name, goal: 'Стабильная сборка', ...dates }))
    assert.equal(r.statusCode, 201, r.body)
    const url = '/sprints/' + r.json().id
    assert.ok(r.headers.location?.endsWith(url))
    assert.equal(r.json().state, 'PLANNED')
    return url
  }
  const child = info.types.find((x) => x.level === -1)!.id
  const epic = info.types.find((x) => x.level === 1)!.id
  return { ...f, anna, ivan, config, make, board, add, plan, child, epic, info }
}

test('P2-01 P2-03 AC-P2-01: count parent estimates once, inherit membership, paginate, reject epic and subtask assignments', async (t) => {
  const { anna, ivan, board, add, plan, epic, child, info } = await setup(t)
  const a = await add('Экран', 3),
    b = await add('Запрос', 5),
    c = await add('Проверка'),
    d = await add('Позже')
  const sub = await add('Макет', 2, { type_id: child, parent_id: a.id })
  const high = await add('Тема', 13, { type_id: epic })
  const url = await plan('Сборка 1')
  const path = '/boards/' + board
  assert.equal((await ivan.send('/sprints', post({ name: 'Личный', board_id: board }))).statusCode, 403)
  assert.equal(
    (await anna.send('/sprints', post({ name: 'Не Scrum', board_id: info.board_id }))).statusCode,
    422,
  )
  assert.equal((await anna.send(url + '/start', start(1))).statusCode, 409)
  for (const invalid of [[a.id, a.id], [sub.id], [high.id]]) {
    assert.equal((await anna.send(url + '/members', members(invalid))).statusCode, 422)
  }
  const r = await anna.send(url + '/members', members([a.id, b.id, c.id]))
  assert.equal(r.statusCode, 200, r.body)
  const { sprint } = r.json()
  assert.equal(sprint.version, 2)
  assert.equal(sprint.volume.estimate, 8)
  assert.equal(sprint.volume.count, 3)
  assert.equal(sprint.volume.unestimated, 1)
  assert.equal((await anna.send(url + '/members', members([d.id]))).statusCode, 412)
  const first = (await anna.send(url + '?limit=2')).json()
  assert.equal(first.data.length, 2)
  assert.ok(first.next_cursor)
  const next = (await anna.send(url + '?limit=2&cursor=' + first.next_cursor)).json()
  assert.equal(next.data.length, 1)
  const list = (await anna.send(path + '/sprints')).json()
  assert.equal(list.data[0].volume.estimate, 8)
  const backlog = (await anna.send(path + '?view=BACKLOG')).json().columns[0].data
  assert.deepEqual(
    backlog.map((i: IssueDetail) => i.id),
    [d.id],
  )
  const current = (await anna.send(path + '?sprint_id=' + sprint.id)).json().columns[0].data
  assert.deepEqual(new Set(current.map((i: IssueDetail) => i.id)), new Set([a.id, b.id, c.id, sub.id]))
  const started = await anna.send(url + '/start', start())
  assert.equal(started.statusCode, 200, started.body)
  assert.equal(started.json().volume.estimate, 8)
  assert.equal(started.json().state, 'ACTIVE')
  assert.equal(started.json().estimate_unit, 'POINTS')
})

test('P2-02 AC-P2-02: serialize competing starts, allow parallel sprints with disjoint scope and enforce global assignment', async (t) => {
  const { anna, board, add, plan, make, config } = await setup(t)
  const a = await add('Сборка'),
    b = await add('Доставка')
  const one = await plan('Один'),
    two = await plan('Два'),
    third = await plan('Другая доска', await make())
  for (const [url, id] of [
    [one, a.id],
    [two, b.id],
  ] as const)
    assert.equal((await anna.send(url + '/members', members([id]))).statusCode, 200)
  assert.equal((await anna.send(third + '/members', members([a.id]))).statusCode, 409)
  const attempts = await Promise.all([one, two].map((url) => anna.send(url + '/start', start())))
  assert.deepEqual(attempts.map((r) => r.statusCode).sort(), [200, 409])
  const remaining = attempts[0]?.statusCode === 200 ? two : one
  const parallel = await anna.send('/boards/' + board, {
    ...members([]),
    body: { ...config, parallel_sprints: true },
  })
  assert.equal(parallel.statusCode, 200, parallel.body)
  assert.equal((await anna.send(remaining + '/start', start())).statusCode, 200)
  assert.equal((await anna.send('/boards/' + board, { ...members([], 2), body: config })).statusCode, 409)
  assert.equal(
    (await anna.send('/boards/' + board, { ...members([], 2), body: { ...config, kind: 'BASIC' } }))
      .statusCode,
    409,
  )
  const active = await anna.send('/boards/' + board + '/sprints?state=ACTIVE')
  assert.equal(active.json().data.length, 2)
})

test('P2-04 AC-P2-03: open child blocks close, refresh preview and atomically carry parent to one new sprint on retry', async (t) => {
  const { anna, add, plan, child, board, db } = await setup(t)
  const a = await add('Прототип', 3),
    b = await add('Приёмка', 5)
  const sub = await add('Вёрстка', 2, { type_id: child, parent_id: a.id })
  const url = await plan('Март')
  await anna.send(url + '/members', members([a.id, b.id]))
  await anna.send(url + '/start', start())
  const closed = await finish(anna, b)
  const cc = url + '/completion'
  const preview = await anna.send(cc)
  assert.equal(preview.statusCode, 200, preview.body)
  assert.equal(preview.json().blockers[0].id, sub.id)
  assert.equal(preview.json().done[0].id, b.id)
  const dest = { kind: 'NEW', name: 'Апрель', goal: 'Закончить' }
  const old = preview.json().preview_token
  assert.equal((await anna.send(url + '/complete', complete(old, 3, dest))).statusCode, 409)
  await finish(anna, sub)
  assert.equal((await anna.send(url + '/complete', complete(old, 3, dest))).statusCode, 409)
  const next = (await anna.send(cc)).json()
  assert.equal(next.blockers.length, 0)
  const cmd = complete(next.preview_token, 3, dest)
  const r = await anna.send(url + '/complete', cmd)
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().sprint.state, 'CLOSED')
  assert.equal(r.json().sprint.volume.estimate, 8)
  assert.equal(r.json().sprint.volume.done_estimate, 5)
  assert.deepEqual((await anna.send(url + '/complete', cmd)).json(), r.json())
  const id = r.json().destination.id
  const planned = (await anna.send('/sprints/' + id)).json()
  assert.equal(planned.state, 'PLANNED')
  assert.equal(planned.data[0].id, a.id)
  assert.equal(planned.volume.count, 1)
  assert.equal((await anna.send('/boards/' + board + '/sprints')).json().data.length, 2)
  assert.equal((await anna.send(url, patch({ goal: 'Изменить' }, 4))).statusCode, 409)
  assert.equal((await anna.send(url + '/members', members([b.id], 4))).statusCode, 409)
  await step(anna, closed, 'TODO')
  const unchanged = (await anna.send(url)).json()
  assert.equal(unchanged.volume.done_estimate, 5)
  const intervals = await withTenant(db, smoke.north, (tx) =>
    tx
      .selectFrom('sprint_memberships')
      .selectAll()
      .where('issue_id', '=', a.id)
      .orderBy('joined_at')
      .execute(),
  )
  assert.equal(intervals.length, 2)
  assert.ok(intervals[0]?.left_at)
  assert.equal(intervals[1]?.left_at, null)
})

test('P2-02 P2-03 P2-04: atomic transfer, scope events, frozen unit, reopen, edit and stale destination', async (t) => {
  const { anna, board, add, plan, config, db } = await setup(t)
  const a = await add('Сборка', 3, { original_seconds: 3600, remaining_seconds: 7200, flagged: true })
  const b = await add('Доставка', null)
  const url = await plan('Поток'),
    future = await plan('Дальше')
  const id = url.slice('/sprints/'.length),
    other = future.slice('/sprints/'.length)
  const badDate = await anna.send(url, patch({ ends_at: dates.starts_at }))
  assert.equal(badDate.statusCode, 422, badDate.body)
  assert.equal((await anna.send(url, patch({ name: 'Итерация' }))).statusCode, 200)
  await anna.send(url + '/members', members([a.id], 2))
  assert.equal((await anna.send(url + '/start', start(3))).statusCode, 200)
  assert.equal((await anna.send(url, patch({ name: 'Нельзя' }, 4))).statusCode, 422)
  const edited = await anna.send(url, patch({ goal: 'Выпустить' }, 4))
  assert.equal(edited.statusCode, 200, edited.body)
  assert.equal(edited.json().goal, 'Выпустить')
  const change = await anna.send('/boards/' + board, {
    ...members([]),
    body: { ...config, estimate_unit: 'SECONDS' },
  })
  assert.equal(change.statusCode, 200)
  const current = (await anna.send(url)).json()
  assert.equal(current.estimate_unit, 'POINTS')
  assert.equal(current.volume.flagged, 1)
  assert.equal(current.volume.remaining_seconds, 7200)
  assert.equal((await anna.send(future)).json().estimate_unit, 'SECONDS')
  assert.equal((await anna.send(url + '/members', members([b.id], 5))).statusCode, 200)
  const transfer = (from_version: number) => members([b.id], 1, { from_sprint_id: id, from_version })
  assert.equal((await anna.send(future + '/members', transfer(5))).statusCode, 412)
  assert.equal((await anna.send(url)).json().volume.count, 2)
  const moved = await anna.send(future + '/members', transfer(6))
  assert.equal(moved.statusCode, 200, moved.body)
  assert.equal(moved.json().source.version, 7)
  assert.equal(moved.json().sprint.version, 2)
  const back = await anna.send(
    url + '/members',
    members([b.id], 7, { from_sprint_id: other, from_version: 2 }),
  )
  assert.equal(back.statusCode, 200, back.body)
  const repriced = await anna.send('/issues/' + a.id, patch({ points: 8.25, remaining_seconds: 600 }))
  assert.equal(repriced.statusCode, 200, repriced.body)
  const done = await finish(anna, repriced.json<IssueDetail>())
  assert.equal((await anna.send(url)).json().volume.done_estimate, 8.25)
  const before = (await anna.send(url + '/completion')).json()
  await step(anna, done, 'TODO')
  assert.equal((await anna.send(url)).json().volume.done_estimate, 0)
  assert.equal((await anna.send(url + '/complete', complete(before.preview_token, 8))).statusCode, 409)
  const token = (await anna.send(url + '/completion')).json().preview_token
  const send = (version: number) =>
    anna.send(url + '/complete', complete(token, 8, { kind: 'PLANNED', id: other, version }))
  assert.equal((await send(2)).statusCode, 412)
  assert.equal((await anna.send(url)).json().state, 'ACTIVE')
  const final = await send(3)
  assert.equal(final.statusCode, 200, final.body)
  assert.equal(final.json().destination.version, 4)
  const recipient = (await anna.send(future)).json()
  assert.equal(recipient.volume.count, 2)
  assert.equal(recipient.volume.estimate, 3600)
  assert.equal(recipient.volume.unestimated, 1)
  const events = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('sprint_events').selectAll().where('sprint_id', '=', id).orderBy('seq').execute(),
  )
  assert.deepEqual(
    events.map((e) => Number(e.seq)),
    events.map((_, i) => i + 1),
  )
  assert.deepEqual(
    events.filter((e) => e.issue_id === b.id).map((e) => e.event_type),
    ['JOIN', 'LEAVE', 'JOIN', 'FINISH'],
  )
  const price = events.find((e) => e.event_type === 'REESTIMATE')
  assert.equal(price?.before_data?.estimate, 3)
  assert.equal(price?.after_data?.estimate, 8.25)
  assert.equal(events.filter((e) => e.event_type === 'STATUS').length, 4)
  assert.equal(events[0]?.event_type, 'START')
})

test('P2-02 P2-04 B1-05: no count or keys for hidden work, full access required at start, preview and close', async (t) => {
  const { anna, ivan, add, plan } = await setup(t)
  const acl = await anna.send(project + '/permission-scheme', {
    ...members([]),
    body: {
      bindings: [],
      grants: [{ subject: { user_id: smoke.ivan }, action: 'sprint.manage', effect: 'ALLOW' }],
    },
  })
  assert.equal(acl.statusCode, 200, acl.body)
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Дирекция', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const hidden = await add('Только дирекция', 100, { security_level_id: level.id })
  const publicItem = await add('Продукт', 2)
  const url = await plan('Права')
  await anna.send(url + '/members', members([publicItem.id, hidden.id]))
  const visible = await ivan.send(url)
  assert.equal(visible.statusCode, 200)
  assert.equal(visible.json().volume.estimate, 2)
  assert.equal(visible.json().volume.count, 1)
  assert.equal(visible.json().data.length, 1)
  assert.ok(!visible.body.includes(hidden.id))
  assert.equal(
    (await ivan.send(url + '/members', members([], 2, { remove_ids: [hidden.id] }))).statusCode,
    404,
  )
  assert.equal((await ivan.send(url + '/start', start())).statusCode, 403)
  assert.equal((await anna.send(url + '/start', start())).statusCode, 200)
  const denied = await ivan.send(url + '/completion')
  assert.equal(denied.statusCode, 403)
  assert.ok(!denied.body.includes(hidden.key))
  const ticket = (await anna.send(url + '/completion')).json().preview_token
  assert.equal((await ivan.send(url + '/complete', complete(ticket, 3))).statusCode, 403)
  const closed = await anna.send(url + '/complete', complete(ticket, 3))
  assert.equal(closed.statusCode, 200, closed.body)
  assert.equal((await ivan.send(url)).json().volume.estimate, 2)
})

test('P2-01 P2-02 P2-03: COUNT, paired dates, cross-board checks and rejection of completed work', async (t) => {
  const { anna, make, plan, add, board } = await setup(t)
  const unit = await make({ estimate_unit: 'COUNT' })
  const url = await plan('Штуки', unit)
  const other = await plan('Другая доска', board)
  const a = await add('Пункт', 8.75),
    b = await add('Этап')
  const c = await finish(anna, await add('Сдано'))
  const path = url + '/members'
  assert.equal((await anna.send(url, patch({ starts_at: null }))).statusCode, 422)
  assert.equal((await anna.send(path, members([a.id], 1, { from_version: 1 }))).statusCode, 422)
  assert.equal(
    (await anna.send(path, members([a.id], 1, { from_sprint_id: other.split('/').pop(), from_version: 1 })))
      .statusCode,
    422,
  )
  assert.equal((await anna.send(path, members([c.id]))).statusCode, 409)
  assert.equal((await anna.send(path, members([a.id, b.id]))).statusCode, 200)
  await finish(anna, a)
  assert.equal((await anna.send(url + '/start', start())).statusCode, 409)
  const removed = await anna.send(path, members([], 2, { remove_ids: [a.id] }))
  assert.equal(removed.statusCode, 200)
  assert.equal(removed.json().sprint.volume.estimate, 1)
  assert.equal(removed.json().sprint.volume.unestimated, 0)
  const result = await anna.send(url + '/start', start(3))
  assert.equal(result.statusCode, 200)
  assert.equal(result.json().estimate_unit, 'COUNT')
  const view = (await anna.send('/boards/' + unit)).json()
  assert.deepEqual(
    view.columns[0].data.map((i: IssueDetail) => i.id),
    [b.id],
  )
  assert.equal((await anna.send('/boards/' + board + '?sprint_id=' + result.json().id)).statusCode, 404)
  assert.equal(
    (await anna.send('/boards/' + unit + '?view=BACKLOG&sprint_id=' + result.json().id)).statusCode,
    422,
  )
  await finish(anna, b)
  const preview = (await anna.send(url + '/completion')).json()
  assert.equal(preview.done.length, 1)
  assert.equal(preview.remaining.length, 0)
  const empty = await anna.send(
    url + '/complete',
    complete(preview.preview_token, 4, { kind: 'NEW', name: 'Пусто' }),
  )
  assert.equal(empty.statusCode, 422)
  const final = await anna.send(url + '/complete', complete(preview.preview_token, 4))
  assert.equal(final.statusCode, 200)
  assert.equal(final.json().sprint.volume.done_estimate, 1)
  assert.equal((await anna.send('/boards/' + unit + '?sprint_id=' + result.json().id)).statusCode, 422)
})

test('W1-05 P2-01: converting a member to a child and back requires separate versioned placement consent', async (t) => {
  const { anna, plan, add, child, db } = await setup(t)
  const parent = await add('Оформление', 8),
    item = await add('Текст', 3)
  const url = await plan('Команда')
  await anna.send(url + '/members', members([item.id, parent.id]))
  await anna.send(url + '/start', start())
  const path = '/issues/' + item.id + '/convert'
  const change = { type_id: child, parent_id: parent.id }
  const preview = (body: unknown) => anna.send(path + '/preview', post(body))
  const before = (await preview(change)).json()
  assert.deepEqual(before.sprint_actions, ['INHERIT'])
  const command = { ...change, confirmation: before.confirmation }
  assert.equal((await anna.send(path, post(command, 1))).statusCode, 422)
  assert.equal((await anna.send(path, post({ ...command, sprint_placement: 'BACKLOG' }, 1))).statusCode, 422)
  const merged = await anna.send(path, post({ ...command, sprint_placement: 'INHERIT' }, 1))
  assert.equal(merged.statusCode, 200, merged.body)
  assert.equal((await anna.send(url)).json().volume.estimate, 8)
  const back = { type_id: p.bug, parent_id: null }
  const choice = (await preview(back)).json()
  assert.deepEqual(choice.sprint_actions, ['BACKLOG', 'SAME'])
  const rename = await anna.send(url, patch({ goal: 'Сверка' }, 4))
  assert.equal(rename.statusCode, 200, rename.body)
  const promote = (confirmation: string) =>
    anna.send(path, post({ ...back, confirmation, sprint_placement: 'SAME' }, 2))
  assert.equal((await promote(choice.confirmation)).statusCode, 409)
  const accepted = await promote((await preview(back)).json().confirmation)
  assert.equal(accepted.statusCode, 200, accepted.body)
  assert.equal((await anna.send(url)).json().volume.estimate, 11)
  const events = await withTenant(db, smoke.north, (tx) =>
    tx
      .selectFrom('sprint_events')
      .select('event_type')
      .where('issue_id', '=', item.id)
      .orderBy('seq')
      .execute(),
  )
  assert.deepEqual(
    events.map((e) => e.event_type),
    ['START', 'LEAVE', 'JOIN'],
  )
})
