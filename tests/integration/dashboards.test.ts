import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { withTenant } from '../../packages/db/src/index.js'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import type { Dashboard, DashboardWidget } from '../../packages/contracts/src/dashboards.js'
import { setup, post, patch, project } from '../fixtures/sprints.js'
import { smoke, type Browser } from '../fixtures/api.js'

const base = '/dashboards'
const chart: DashboardWidget = {
  title: 'Распределение',
  source_id: p.north,
  source_type: 'PROJECT',
  type: 'PIE',
  group_fields: ['STATUS'],
  period: 'ALL',
  days: 30,
  metric: 'COUNT',
  width: 4,
  height: 2,
}
const number: DashboardWidget = { ...chart, type: 'NUMBER', group_fields: [], title: 'Всего задач' }
const standard = { visibility: 'PRIVATE', name: 'Обзор', project_id: null, widgets: [chart] }
const shared = { ...standard, visibility: 'SHARED', grants: [{ subject_id: smoke.ivan, role: 'VIEW' }] }
const put = (version: number, body: unknown) => ({ method: 'PUT' as const, version, body })
const drop = (version: number) => ({ method: 'DELETE' as const, version })
const get = async (user: Browser, path: string) => {
  const response = await user.send(path)
  assert.equal(response.statusCode, 200, response.body)
  return response.json<Dashboard>()
}
const today = new Date().toISOString().slice(0, 10)
const query = async (user: Browser) => {
  const r = await user.send(
    '/reports/query',
    post({
      source_id: p.north,
      source_type: 'PROJECT',
      report: 'CUSTOM',
      from: today,
      to: today,
      timezone: 'UTC',
      settings: { group_fields: ['STATUS'] },
    }),
  )
  assert.equal(r.statusCode, 200, r.body)
  return r.json()
}
test('P5-07 AC-P5-04: seven tasks for the owner, five for the reader, no edit permission, no item after loss of source access', async (t) => {
  const { db, anna, ivan, add } = await setup(t)
  const secret = await anna.send(
    project + '/security-levels',
    post({ name: 'Дирекция', members: [{ role: 'project_admin' }] }),
  )
  const visible = []
  for (let n = 0; n < 5; n++) visible.push((await add('Задача ' + n)).key)
  for (let n = 0; n < 2; n++) await add('Закрытые данные ' + n, 5, { security_level_id: secret.json().id })
  const created = await anna.send(base, post(shared))
  assert.equal(created.statusCode, 201, created.body)
  const path = base + '/' + created.json().id
  const reader = await get(ivan, path)
  assert.equal(reader.role, 'VIEW')
  assert.equal(reader.widgets.length, 1)
  assert.equal(reader.grants, undefined)
  const owner = await query(anna)
  const result = await query(ivan)
  assert.equal(owner.analysis.custom.total, 7)
  assert.equal(result.analysis.custom.total, 5)
  assert.equal(result.analysis.custom.segments[0].count, 5)
  assert.ok(!JSON.stringify(result).includes('Закрытые данные'))
  const url =
    '/reports/runs/' + result.run_id + '/items?segment=' + result.analysis.custom.segments[0].segment
  const first = await ivan.send(url + '&limit=3')
  assert.equal(first.statusCode, 200)
  assert.equal(first.json().data.length, 3)
  const last = await ivan.send(url + '&limit=3&cursor=' + first.json().next_cursor)
  assert.deepEqual(new Set([...first.json().data, ...last.json().data].map((i) => i.key)), new Set(visible))
  assert.equal((await anna.send(url)).statusCode, 404)
  assert.equal((await ivan.send(path, put(1, { widgets: [] }))).statusCode, 403)
  assert.equal((await ivan.send(path, drop(1))).statusCode, 403)
  await withTenant(db, smoke.north, (tx) =>
    tx.updateTable('project_members').set({ state: 'DISABLED' }).where('user_id', '=', smoke.ivan).execute(),
  )
  const denied = await ivan.send(url)
  assert.equal(denied.statusCode, 404, denied.body)
  assert.ok(!denied.body.includes(visible[0]!))
  const hidden = await get(ivan, path)
  assert.deepEqual(Object.keys(hidden.widgets[0]!).sort(), ['height', 'id', 'restricted', 'width'])
  assert.ok(!JSON.stringify(hidden).includes(chart.source_id))
  assert.equal(
    (await ivan.send(base, post({ copy_from_id: reader.id, name: 'Моё' }))).json().widgets.length,
    0,
  )
})
test('P5-07: provision a project panel, apply layout changes atomically and privately copy only visible widgets, never another person’s grants', async (t) => {
  const { anna, ivan, make } = await setup(t)
  const available = await ivan.send(base + '?project_id=' + p.north)
  assert.equal(available.statusCode, 200, available.body)
  const initial = available.json().data[0]
  assert.equal(initial.is_default, true)
  assert.equal(initial.role, 'VIEW')
  const source = await get(anna, base + '/' + initial.id)
  assert.deepEqual(
    source.widgets.map((w) => ('type' in w ? w.type : null)),
    ['PIE', 'NUMBER', 'BAR'],
  )
  assert.ok('overdue' in source.widgets[1]! && source.widgets[1].overdue)
  assert.equal(
    (await anna.send(base + '/' + initial.id, put(1, { visibility: 'PRIVATE', project_id: null })))
      .statusCode,
    422,
  )
  const filter = await anna.send(
    '/filters',
    post({ name: 'Для себя', jql: 'project=SHOP', columns: ['key', 'summary'] }),
  )
  const personal = {
    ...number,
    title: 'Не раскрывать',
    source_type: 'FILTER',
    source_id: filter.json().id,
    filter_jql: 'project=SHOP',
  }
  const board = await make({ kind: 'KANBAN' })
  const matrix = {
    ...number,
    type: 'MATRIX',
    source_type: 'BOARD',
    source_id: board,
    group_fields: ['ASSIGNEE', 'LABEL'],
  }
  const created = await anna.send(
    base,
    post({ ...shared, grants: [{ subject_id: smoke.ivan, role: 'EDIT' }], widgets: [personal, matrix] }),
  )
  assert.equal(created.statusCode, 201, created.body)
  const path = base + '/' + created.json().id
  const editor = await get(ivan, path)
  assert.equal(editor.role, 'EDIT')
  assert.ok(!JSON.stringify(editor).includes('Не раскрывать'))
  const copy = await ivan.send(base, post({ copy_from_id: editor.id, name: 'Мой экран' }))
  assert.equal(copy.statusCode, 201, copy.body)
  assert.equal(copy.json().visibility, 'PRIVATE')
  assert.equal(copy.json().owner_id, smoke.ivan)
  assert.equal(copy.json().widgets.length, 1)
  assert.deepEqual(copy.json().grants, [])
  const privateURL = base + '/' + copy.json().id
  assert.equal((await anna.send(privateURL)).statusCode, 404)
  assert.equal((await ivan.send(path, put(1, { grants: [] }))).statusCode, 403)
  const edit = await ivan.send(
    path,
    put(1, { name: 'Команда', widgets: [{ ...matrix, width: 8, height: 5 }, editor.widgets[0]] }),
  )
  assert.equal(edit.statusCode, 200, edit.body)
  assert.equal(edit.json().version, 2)
  assert.equal((await ivan.send(path, put(1, { name: 'Старая версия' }))).statusCode, 412)
  const owner = await get(anna, path)
  assert.equal(owner.name, 'Команда')
  assert.equal(owner.widgets[0]!.width, 8)
  assert.equal(owner.widgets[0]!.height, 5)
  assert.equal('title' in owner.widgets[1]! && owner.widgets[1].title, personal.title)
  const grant = await anna.send(path, put(2, { visibility: 'PRIVATE' }))
  assert.equal(grant.statusCode, 200, grant.body)
  assert.deepEqual(grant.json().grants, [])
  assert.equal((await ivan.send(path)).statusCode, 404)
  assert.equal((await anna.send(path, drop(3))).statusCode, 204)
  assert.equal((await anna.send(path)).statusCode, 404)
  assert.equal((await ivan.send(privateURL, drop(1))).statusCode, 204)
})
test('P5-07: dimensions, sources, grants, hidden widget references, saved expressions and concurrent updates are checked at save time', async (t) => {
  const { anna, ivan, add } = await setup(t)
  const make = (body: unknown) => anna.send(base, post(body))
  const bad = [
    { widgets: [{ ...chart, type: 'MATRIX' }] },
    { widgets: [{ ...chart, group_fields: [] }] },
    { widgets: [{ ...number, filter_jql: 'summary = (' }] },
    { widgets: [{ ...number, width: 13 }] },
    { project_id: p.north },
    { visibility: 'PROJECT' },
    { grants: shared.grants },
    { visibility: 'SHARED', grants: [{ subject_id: smoke.anna, role: 'EDIT' }] },
    { visibility: 'SHARED', grants: [{ subject_id: randomUUID(), role: 'EDIT' }] },
  ]
  for (const item of bad) {
    const failed = await make({ ...standard, ...item })
    assert.equal(failed.statusCode, 422, failed.body)
  }
  assert.equal(
    (await make({ ...standard, widgets: [{ ...number, source_id: randomUUID() }] })).statusCode,
    404,
  )
  assert.equal(
    (await ivan.send(base, post({ ...standard, visibility: 'PROJECT', project_id: p.north }))).statusCode,
    403,
  )
  const ok = await make({
    ...standard,
    visibility: 'PROJECT',
    project_id: p.north,
    widgets: [
      number,
      { ...chart, type: 'LINE' },
      { ...number, type: 'ACTIVITY' },
      { ...number, type: 'TABLE' },
    ],
  })
  assert.equal(ok.statusCode, 201, ok.body)
  const path = base + '/' + ok.json().id
  const page = (await anna.send(base + '?limit=1')).json()
  assert.ok(page.next_cursor)
  assert.equal((await anna.send(base + '?limit=1&cursor=' + page.next_cursor)).json().data.length, 1)
  const missing = { restricted: true, id: randomUUID(), width: 1, height: 1 }
  assert.equal((await anna.send(path, put(1, { widgets: [missing] }))).statusCode, 422)
  const attempts = await Promise.all(['A', 'B'].map((name) => anna.send(path, put(1, { name }))))
  assert.deepEqual(attempts.map((r) => r.statusCode).sort(), [200, 412])
  assert.equal((await get(anna, path)).widgets.length, 4)
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Совет', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const issue = await add('Новый объект')
  const report = await query(ivan)
  const hidden = await anna.send('/issues/' + issue.id, patch({ security_level_id: level.id }))
  assert.equal(hidden.statusCode, 200)
  assert.equal((await ivan.send('/reports/runs/' + report.run_id + '/items?segment=ALL')).statusCode, 410)
})

test('P5-07 B2-05: slot IDs survive edits, stay local to one dashboard and cannot be repeated or reused after removal', async (t) => {
  const { anna } = await setup(t)
  const make = async () =>
    (await anna.send(base, post({ ...standard, widgets: [number, chart] }))).json<Dashboard>()
  const first = await make()
  const second = await make()
  const path = base + '/' + first.id
  const [a, b] = first.widgets.map((w) => w.id)
  const changed = { ...chart, existing_id: b, width: 9, title: 'Изменённый виджет' }
  const same = { ...number, existing_id: a }
  for (const widgets of [
    [changed, changed],
    [changed, { restricted: true, id: b, width: 1, height: 1 }],
    [{ ...same, existing_id: second.widgets[0]!.id }],
    [{ ...changed, existing_id: randomUUID() }],
  ])
    assert.equal((await anna.send(path, put(1, { widgets }))).statusCode, 422)
  assert.deepEqual((await get(anna, path)).widgets, first.widgets)
  const saved = await anna.send(path, put(1, { widgets: [changed, same, number] }))
  assert.equal(saved.statusCode, 200, saved.body)
  const slots = saved.json<Dashboard>().widgets
  assert.deepEqual(slots.map((w) => w.id).slice(0, 2), [b, a])
  assert.equal(new Set(slots.map((w) => w.id)).size, 3)
  assert.ok(!saved.body.includes('existing_id'))
  assert.equal((await anna.send(path, put(1, { widgets: [same] }))).statusCode, 412)
  assert.equal((await anna.send(path, put(2, { widgets: [same] }))).statusCode, 200)
  assert.equal((await anna.send(path, put(3, { widgets: [changed] }))).statusCode, 422)
  const copy = await anna.send(base, post({ name: 'Копия', copy_from_id: first.id }))
  assert.notEqual(copy.json<Dashboard>().widgets[0]!.id, a)
  assert.equal((await anna.send(base, post({ ...standard, widgets: [same] }))).statusCode, 422)
})

test('P5-07 AC-P5-04: compare a draft only as a current editor, never reveal hidden sources or change the version', async (t) => {
  const { anna, ivan } = await setup(t)
  const hidden = await anna.send(
    '/filters',
    post({ name: 'Приватный фильтр', jql: 'project=SHOP', columns: ['key'] }),
  )
  const personal = { source_type: 'FILTER', source_id: hidden.json().id }
  const created = await anna.send(
    base,
    post({
      ...shared,
      grants: [{ subject_id: smoke.ivan, role: 'EDIT' }],
      widgets: [{ ...number, ...personal, title: 'Личный заголовок' }, chart],
    }),
  )
  assert.equal(created.statusCode, 201, created.body)
  const { id, widgets } = created.json<Dashboard>()
  const path = base + '/' + id
  const visible = { source_type: 'PROJECT', source_id: p.north }
  const sources = [
    visible,
    personal,
    { ...visible, source_id: p.south },
    { ...visible, filter_jql: 'summary = (' },
    { ...visible, source_id: randomUUID() },
  ]
  const review = () => ivan.send(path + '/review', { method: 'POST', body: { sources }, noKey: true })
  const response = await review()
  assert.equal(response.statusCode, 200, response.body)
  assert.deepEqual(response.json().allowed, [true, false, false, false, false])
  assert.deepEqual(response.json().current, await get(ivan, path))
  assert.equal(response.json().current.version, 1)
  for (const secret of ['Личный заголовок', 'Приватный фильтр', personal.source_id, 'summary = ('])
    assert.ok(!response.body.includes(secret))
  const unchanged = await get(anna, path)
  assert.equal(unchanged.version, 1)
  const blind = { ...number, existing_id: widgets[0]!.id }
  const rejected = await ivan.send(path, put(1, { widgets: [blind] }))
  assert.equal(rejected.statusCode, 422)
  assert.ok(!rejected.body.includes('Приватный фильтр'))
  assert.deepEqual((await get(anna, path)).widgets, unchanged.widgets)
  assert.equal(
    (await ivan.send(path + '/review', post({ sources: Array(25).fill(visible) }))).statusCode,
    422,
  )
  assert.equal((await ivan.send(path + '/review', post({ sources: [number] }))).statusCode, 422)
  assert.equal((await anna.send(path, put(1, { grants: shared.grants }))).statusCode, 200)
  assert.equal((await review()).statusCode, 403)
  assert.equal((await anna.send(path, put(2, { visibility: 'PRIVATE' }))).statusCode, 200)
  assert.equal((await review()).statusCode, 404)
})
