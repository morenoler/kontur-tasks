import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import {
  defaultLayout,
  type ViewItems,
  type ViewRecord,
  type ViewKind,
} from '../../packages/contracts/src/views.js'
import { setup as base, post, patch, project, dates } from '../fixtures/sprints.js'
import { smoke } from '../fixtures/api.js'

const url = (id: string) => '/views/' + id
const remove = (version = 1) => ({ method: 'DELETE' as const, version, key: randomUUID() })
const range = 'from=2027-01-30&to=2027-02-02'
const card = (id: string) => '/issues/' + id
async function setup(t: TestContext) {
  const f = await base(t)
  const { anna, info } = f
  const input = (kind: ViewKind, extra: object = {}) => ({
    kind,
    name: 'Моя работа',
    project_id: info.id,
    visibility: 'PRIVATE',
    layout: defaultLayout,
    ...extra,
  })
  const save = async (kind: ViewKind, extra: object = {}) => {
    const response = await anna.send('/views', post(input(kind, extra)))
    assert.equal(response.statusCode, 201, response.body)
    return response.json<ViewRecord>()
  }
  const read = async (path: string, user = anna) => {
    const res = await user.send(path)
    assert.equal(res.statusCode, 200, res.body)
    return res.json<ViewItems>()
  }
  const level = async () =>
    (
      await anna.send(
        project + '/security-levels',
        post({ name: 'Для руководителей', members: [{ role: 'project_admin' }] }),
      )
    ).json().id
  return { ...f, input, save, read, level }
}

test('W3-02 AC-W3-02: inclusive cross-month ranges, single day and unscheduled issues, sprint and release layers, visible BLOCKS and independent dates', async (t) => {
  const { anna, ivan, save, level, read, add, plan } = await setup(t)
  const calendar = await save('CALENDAR', {
    visibility: 'PROJECT',
    layout: { ...defaultLayout, sprints: true, releases: true },
  })
  const timeline = await save('TIMELINE', { visibility: 'PROJECT' })
  const task = await add('Запуск', 8, { start_date: '2027-01-30', due_date: '2027-02-02' })
  const open = await add('Только начало', null, { start_date: '2027-02-02' })
  const finish = await add('Только срок', null, { due_date: '2027-01-30' })
  const free = await add('Без дат')
  await add('Вне интервала', null, { start_date: '2027-01-01', due_date: '2027-01-29' })
  const hidden = await add('Личные расчёты', null, {
    security_level_id: await level(),
    due_date: '2027-02-01',
  })
  for (const [i, id] of [open.id, hidden.id].entries()) {
    const r = await anna.send(card(task.id) + '/links', post({ target_id: id, kind: 'BLOCKS' }, 1 + i))
    assert.equal(r.statusCode, 201, r.body)
  }
  await plan('Итерация')
  const release = await anna.send(project + '/releases', post({ name: 'Версия', target_date: '2027-02-01' }))
  assert.equal(release.statusCode, 201, release.body)
  const sorted = [task.id, open.id, finish.id, free.id].sort()
  const path = url(calendar.id) + '/items?' + range
  const page = await read(path, ivan)
  assert.equal(page.total, 4)
  assert.deepEqual(page.data.map((r) => r.id).sort(), sorted)
  assert.deepEqual(page.layers.map((l) => l.kind).sort(), ['RELEASE', 'SPRINT'])
  assert.equal(page.layers.find((l) => l.kind === 'RELEASE')?.from, '2027-02-01')
  assert.equal(page.layers.find((l) => l.kind === 'SPRINT')?.from, dates.starts_at.slice(0, 10))
  const sprintOnly = await read(path + '&releases=false&sprints=true', ivan)
  assert.deepEqual(sprintOnly.layers, page.layers.filter(layer => layer.kind === 'SPRINT'))
  const releaseOnly = await read(path + '&releases=true&sprints=false', ivan)
  assert.deepEqual(releaseOnly.layers, page.layers.filter(layer => layer.kind === 'RELEASE'))
  assert.deepEqual((await read(path + '&releases=false&sprints=false', ivan)).layers, [])
  assert.equal(JSON.stringify(page).includes(hidden.id), false)
  const day = await read(url(calendar.id) + '/items?from=2027-01-31&to=2027-01-31', ivan)
  assert.deepEqual(day.data.map((r) => r.id).sort(), [task.id, free.id].sort())
  const lines = url(timeline.id) + '/items?' + range
  assert.deepEqual((await read(lines, ivan)).data.find((r) => r.id === task.id)?.blocks, [open.id])
  assert.deepEqual(
    (await read(lines)).data.find((r) => r.id === task.id)?.blocks.sort(),
    [open.id, hidden.id].sort(),
  )
  const datesAfter = { start_date: '2027-02-01', due_date: '2027-02-04' }
  const changed = await anna.send(card(task.id), patch(datesAfter, 3))
  assert.equal(changed.statusCode, 200, changed.body)
  assert.equal((await anna.send(card(task.id), patch(datesAfter, 3))).statusCode, 412)
  for (const route of [path, lines, project + '/view-items?kind=LIST']) {
    const rows = await read(route, ivan)
    const item = rows.data.find((r) => r.id === task.id)!
    assert.equal(item.start_date, datesAfter.start_date)
    assert.equal(item.due_date, datesAfter.due_date)
    assert.equal(item.points, 8)
    assert.equal(rows.data.find((r) => r.id === open.id)?.start_date, '2027-02-02')
  }
  assert.equal((await anna.send(path.replace('2027-02-02', '2027-01-29'))).statusCode, 422)
  assert.equal((await anna.send(lines.split('&')[0]!)).statusCode, 422)
})

test('W3-02 AC-W3-02: visible activity and seven local calendar days, every bucket drills down to the same accessible issues', async (t) => {
  const { anna, ivan, add, level, read } = await setup(t)
  const path = project + '/view-items?kind=SUMMARY'
  const today = Temporal.PlainDate.from((await read(path, ivan)).today)
  const a = await add('Начало', null, { assignee_id: smoke.ivan, due_date: today.toString() })
  await add('Конец', null, { due_date: today.add({ days: 6 }).toString() })
  await add('Позже', null, { due_date: today.add({ days: 7 }).toString() })
  const secret = await add('Скрытый расчёт', null, {
    security_level_id: await level(),
    due_date: today.toString(),
  })
  await anna.send(card(a.id), patch({ summary: 'Чистовая' }))
  const page = await read(path, ivan)
  assert.equal(page.total, 3)
  assert.ok(!JSON.stringify(page).includes(secret.id))
  assert.ok(!JSON.stringify(page).includes(secret.summary))
  assert.equal(page.events[0]?.summary, 'Чистовая')
  assert.equal(page.events[0]?.kind, 'issue.updated')
  assert.equal(page.buckets.filter((r) => r.dimension === 'DUE').length, 2)
  for (const b of page.buckets) {
    const details = await read(path + '&dimension=' + b.dimension + '&value=' + b.value, ivan)
    assert.equal(details.data.length, b.count)
    assert.equal(details.total, b.count)
    assert.ok(!details.data.some((r) => r.id === secret.id))
  }
  const dayPath = path + '&from=' + today.toString() + '&to=' + today.toString()
  const day = await read(dayPath, ivan)
  assert.deepEqual(
    day.data.map((record) => record.id),
    [a.id],
  )
  assert.deepEqual([...new Set(day.events.map((record) => record.issue_id))], [a.id])
  for (const b of day.buckets) {
    assert.equal(b.count, 1)
    const details = await read(dayPath + '&dimension=' + b.dimension + '&value=' + b.value, ivan)
    assert.deepEqual(
      details.data.map((record) => record.id),
      [a.id],
    )
  }
  assert.equal((await read(path, anna)).total, 4)
  assert.equal((await anna.send(path + '&dimension=DUE')).statusCode, 422)
  assert.equal(
    (await anna.send(project + '/view-items?kind=LIST&dimension=PRIORITY&value=abc')).statusCode,
    422,
  )
})

test('W3-02: personal edits create an isolated copy, reject stale writes, preserve sort, grouping, pagination and private filters', async (t) => {
  const { anna, ivan, add, save, input, read } = await setup(t)
  const a = await add('Апрель'),
    b = await add('Май')
  await add('Июнь', null, { assignee_id: smoke.ivan })
  const layout = {
    ...defaultLayout,
    jql: 'project = SHOP AND assignee IS EMPTY',
    columns: ['key', 'summary'],
    sort_by: 'SUMMARY',
    direction: 'DESC',
    group_by: 'PRIORITY',
  }
  const shared = await save('LIST', { visibility: 'PROJECT', layout })
  assert.equal((await ivan.send('/views', post(input('LIST', { visibility: 'PROJECT' })))).statusCode, 403)
  const path = url(shared.id)
  const list = project + '/views'
  const head = await read(path + '/items?limit=1', ivan)
  assert.equal(head.total, 2)
  assert.equal(head.data[0]?.id, b.id)
  const next = '&cursor=' + encodeURIComponent(head.next_cursor!)
  assert.equal((await read(path + '/items?limit=1' + next, ivan)).data[0]?.id, a.id)
  assert.equal((await anna.send(path + '/items?limit=1' + next)).statusCode, 409)
  const copy = await ivan.send(path, patch({ name: 'Личная версия' }))
  assert.equal(copy.statusCode, 200, copy.body)
  const privateView = copy.json<ViewRecord>()
  assert.notEqual(privateView.id, shared.id)
  assert.equal(privateView.owner_id, smoke.ivan)
  assert.equal(privateView.visibility, 'PRIVATE')
  assert.deepEqual(privateView.layout, layout)
  assert.equal((await anna.send(url(privateView.id))).statusCode, 404)
  assert.equal((await anna.send(list)).json().data.length, 1)
  assert.equal((await ivan.send(list)).json().data.length, 2)
  assert.equal((await ivan.send(path, remove())).statusCode, 403)
  assert.equal((await anna.send(path)).json().name, shared.name)
  const personal = await anna.send(path, patch({ personal_copy: true }))
  assert.equal(personal.json().visibility, 'PRIVATE')
  assert.equal((await anna.send(path, patch({ name: 'Обновлено' }))).json().version, 2)
  assert.equal((await anna.send(path, patch({ name: 'Назад' }))).statusCode, 412)
  assert.equal((await ivan.send(path + '/items?limit=1' + next)).statusCode, 409)
  assert.equal((await anna.send(path, remove(2))).statusCode, 204)
  assert.equal((await ivan.send(path)).statusCode, 404)
  assert.equal((await ivan.send(url(privateView.id), remove())).statusCode, 204)
})
test('W3-02: view references never publish private filters, edits and revocation are evaluated on every read', async (t) => {
  const { anna, ivan, save, input, add, read } = await setup(t)
  const a = await add('Одна'),
    b = await add('Другая')
  const filter = (
    await anna.send('/filters', post({ name: 'Одна', jql: 'issue = ' + a.key, columns: ['key'] }))
  ).json()
  assert.ok(filter.id, JSON.stringify(filter))
  const id = filter.id
  const path = '/filters/' + id
  const grants = (version: number, allow: boolean) =>
    anna.send(path + '/grants', {
      method: 'PUT',
      version,
      body: { grants: allow ? [{ subject_id: smoke.ivan, role: 'VIEW' }] : [] },
    })
  const view = await save('LIST', { visibility: 'PROJECT', filter_id: id })
  const items = url(view.id) + '/items'
  assert.equal((await ivan.send(items)).statusCode, 404)
  assert.equal((await ivan.send(project + '/views')).json().data.length, 0)
  assert.equal((await anna.send(path, remove())).statusCode, 409)
  assert.equal(
    (
      await anna.send(
        '/views',
        post(input('LIST', { filter_id: id, layout: { ...defaultLayout, jql: 'project = SHOP' } })),
      )
    ).statusCode,
    422,
  )
  assert.equal((await grants(1, true)).statusCode, 200)
  assert.equal((await read(items, ivan)).data[0]?.id, a.id)
  assert.equal((await anna.send(path, patch({ jql: 'issue = ' + b.key }, 2))).statusCode, 200)
  assert.equal((await read(items, ivan)).data[0]?.id, b.id)
  assert.equal((await grants(3, false)).statusCode, 200)
  assert.equal((await ivan.send(items)).statusCode, 404)
  assert.equal((await anna.send(url(view.id), remove())).statusCode, 204)
  assert.equal((await anna.send(path, remove(4))).statusCode, 204)
})
