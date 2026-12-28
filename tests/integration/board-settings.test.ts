import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { apiFixture, smoke } from '../fixtures/api.js'
const project_id = smokeProjects.north
const project = '/projects/' + project_id
const post = (body: unknown) => ({ method: 'POST' as const, body, key: randomUUID() })
const put = (body: unknown, version = 1) => ({ method: 'PUT' as const, body, version, key: randomUUID() })
const move = (issue_id: string, in_backlog: boolean, before_issue_id?: string, version = 1) =>
  put({ issue_id, in_backlog, before_issue_id }, version)
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test'),
    viewer = await f.login('elena@north.test')
  const p = (await anna.send(project)).json<ProjectDetail>()
  const statuses = (category: string) => p.statuses.filter((s) => s.category === category).map((s) => s.id)
  const columns = [
    { name: 'Очередь', status_ids: statuses('TODO'), wip_max: 3 },
    { name: 'Работа', status_ids: statuses('IN_PROGRESS') },
    { name: 'Финиш', status_ids: statuses('DONE') },
  ]
  const b = {
    name: 'Поток заказов',
    kind: 'KANBAN',
    project_id,
    columns,
    layout: {
      backlog: true,
      swimlanes: 'ASSIGNEE',
      lanes: [{ name: 'Внутреннее', query: 'summary ~ "проектирование"' }],
      color_by: 'PRIORITY',
      card_fields: ['assignee', 'points', 'labels'],
    },
    quick_filters: [
      { name: 'Срочно', query: 'summary ~ "срочно"' },
      { name: 'Мои', query: 'assignee = currentUser()' },
    ],
  }
  const add = async (
    summary: string,
    extra: Record<string, unknown> = {},
    scope = project,
    type_id: string = smokeProjects.bug,
  ) => {
    const r = await anna.send(scope + '/issues', post({ type_id, summary, ...extra }))
    assert.equal(r.statusCode, 201, r.body)
    return r.json<IssueDetail>()
  }
  const make = async (body: unknown = b) => {
    const cmd = post(body)
    const r = await anna.send('/boards', cmd)
    assert.equal(r.statusCode, 201, r.body)
    assert.deepEqual((await anna.send('/boards', cmd)).json(), r.json())
    const path = '/boards/' + r.json().id
    assert.ok(r.headers.location?.endsWith(path))
    return path
  }
  return { ...f, anna, ivan, viewer, p, columns, b, add, make, primary: '/boards/' + p.board_id }
}
test('P1-03 P1-05 AC-P1-02: WIP is counted after access and before intersecting filters, backlog has independent placement', async (t) => {
  const { anna, ivan, viewer, make, add, b, primary } = await setup(t)
  assert.equal((await ivan.send('/boards', post(b))).statusCode, 403)
  const url = await make()
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Дирекция', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const hidden = await add('Срочно · секрет', { security_level_id: level.id })
  const a = await add('Срочно · договор', { assignee_id: smoke.ivan })
  await add('Срочно · бюджет', { assignee_id: smoke.anna })
  await add('Встреча', { assignee_id: smoke.ivan })
  await add('Планирование')
  const view = await ivan.send(url)
  assert.equal(view.statusCode, 200, view.body)
  const [urgent, mine] = view.json().quick_filters
  assert.ok(!view.body.includes(hidden.id))
  assert.equal(view.json().unmapped_statuses, undefined)
  assert.equal(view.json().layout.swimlanes, 'ASSIGNEE')
  assert.deepEqual(view.json().layout.lanes, [])
  assert.equal(urgent.query, undefined)
  assert.ok(!view.body.includes('проектирование'))
  assert.equal((await anna.send(url)).json().layout.lanes[0].query, b.layout.lanes[0]?.query)
  const quick = url + '?quick_filter_ids=' + urgent.id
  const first = (await ivan.send(quick)).json().columns[0]
  assert.equal(first.count, 4)
  assert.equal(first.filtered_count, 2)
  assert.equal(first.wip_count, 4)
  assert.equal(first.wip_warning, true)
  assert.equal(first.data.length, 2)
  const both = (await ivan.send(quick + ',' + mine.id)).json().columns[0]
  assert.equal(both.data.length, 1)
  assert.equal(both.data[0].id, a.id)
  assert.equal(both.data[0].lane.id, smoke.ivan)
  assert.equal((await ivan.send(url + '?quick_filter_ids=' + randomUUID())).statusCode, 422)
  const moved = await ivan.send(url + '/rank', move(a.id, true))
  assert.equal(moved.statusCode, 200, moved.body)
  const active = (await ivan.send(url)).json().columns[0]
  assert.equal(active.count, 3)
  assert.equal(active.wip_warning, false)
  const backlog = (await ivan.send(url + '?view=BACKLOG')).json()
  assert.equal(backlog.columns[0].data[0].id, a.id)
  assert.equal(backlog.columns[0].data[0].status_id, a.status_id)
  assert.equal((await viewer.send(url + '/rank', move(a.id, false, undefined, 2))).statusCode, 403)
  assert.equal((await ivan.send(url + '/rank', move(a.id, false, undefined, 2))).statusCode, 200)
  assert.equal((await ivan.send(primary)).json().columns[0].count, 4)
  assert.equal((await ivan.send(primary + '?view=BACKLOG')).statusCode, 422)
  assert.equal((await ivan.send('/issues/' + a.id)).json().version, a.version)
})
test('P1-03 P1-04 AC-P1-03: separate boards, strict final column, stable column ids and unmapped status diagnostics', async (t) => {
  const { anna, ivan, primary, p, b, columns, add, make } = await setup(t)
  const a = await add('Первая'),
    c = await add('Вторая')
  const url = await make()
  const result = await anna.send(url + '/rank', move(c.id, false, a.id))
  assert.equal(result.statusCode, 200, result.body)
  assert.equal((await anna.send(url)).json().columns[0].data[0].id, c.id)
  assert.equal((await anna.send(primary)).json().columns[0].data[0].id, a.id)
  assert.equal((await anna.send(project)).json().board_id, p.board_id)
  const list = (await ivan.send(project + '/boards?limit=1')).json()
  assert.equal(list.has_more, true)
  const next = (
    await ivan.send(project + '/boards?limit=1&cursor=' + encodeURIComponent(list.next_cursor))
  ).json()
  assert.notEqual(list.data[0].id, next.data[0].id)
  const [todo, work, done] = columns
  for (const change of [
    { columns: [todo, done, work] },
    { columns: [todo, work, { ...done, status_ids: [] }] },
    { columns: [todo, { ...work, status_ids: todo!.status_ids }, done] },
    { columns: [{ ...todo, wip_min: 4 }, work, done] },
    { columns: [{ ...todo, status_ids: [randomUUID()] }, work, done] },
    { project_id, filter_id: randomUUID() },
    { quick_filters: [{ name: 'Пусто', query: 'bogus = 0' }] },
    { layout: { swimlanes: 'QUERY', lanes: [{ name: 'Сбой', query: 'invalid' }] } },
  ]) {
    const r = await anna.send('/boards', post({ ...b, ...change }))
    assert.equal(r.statusCode, 422, r.body)
  }
  const current = (await anna.send(url)).json()
  const redone = {
    ...b,
    columns: columns.map((col, i) => ({
      ...col,
      id: current.columns[i].id,
      status_ids: i === 0 ? [] : col.status_ids,
    })),
  }
  assert.equal((await ivan.send(url, put(redone, 2))).statusCode, 403)
  assert.equal((await anna.send(url, put(redone))).statusCode, 412)
  const request = put(redone, 2)
  const r = await anna.send(url, request)
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().version, 3)
  assert.equal((await anna.send(url, request)).statusCode, 200)
  const changed = (await anna.send(url)).json()
  assert.equal(changed.columns[0].id, current.columns[0].id)
  assert.equal(changed.columns[0].count, 0)
  assert.equal(changed.unmapped_statuses[0].id, todo!.status_ids[0])
  assert.equal((await anna.send(url + '/rank', move(c.id, false, a.id, 3))).statusCode, 409)
  assert.equal((await anna.send(project)).json().statuses.length, p.statuses.length)
  const modified = await anna.send(
    primary,
    put({ ...b, columns: redone.columns.map(({ name, status_ids }) => ({ name, status_ids })) }),
  )
  assert.equal(modified.statusCode, 200, modified.body)
  assert.equal((await anna.send(project)).json().statuses.length, p.statuses.length)
})
test('P1-03 W4-05: multi-project filter, ordered query lanes, private source loss and favorites never broaden to home project', async (t) => {
  const { anna, ivan, p, b, make, add, db } = await setup(t)
  const extra = (
    await anna.send(
      '/projects',
      post({ key: 'MORE', name: 'Второй', kind: 'SOFTWARE', template: 'STANDARD' }),
    )
  ).json<ProjectDetail>()
  const info = (await anna.send('/projects/' + extra.id)).json<ProjectDetail>()
  const first = await add('Включить договор')
  const second = await add(
    'Включить вторую задачу',
    {},
    '/projects/' + extra.id,
    info.types.find((x) => x.level === 0)!.id,
  )
  await add('Скрыто условием')
  const filter = (
    await anna.send(
      '/filters',
      post({ name: 'Два проекта', columns: ['issue', 'summary'], jql: 'summary ~ "включить"' }),
    )
  ).json()
  const statuses = [...new Map([...p.statuses, ...info.statuses].map((s) => [s.id, s])).values()]
  const columns = ['TODO', 'IN_PROGRESS', 'DONE'].map((category) => ({
    name: category,
    status_ids: statuses.filter((s) => s.category === category).map((s) => s.id),
  }))
  const url = await make({
    ...b,
    columns,
    project_id: null,
    home_project_id: project_id,
    filter_id: filter.id,
    layout: {
      swimlanes: 'QUERY',
      lanes: [
        { name: 'Решения', query: 'summary ~ "договор"' },
        { name: 'Проект', query: 'project = SHOP' },
      ],
    },
  })
  const read = (await anna.send(url)).json()
  const cards = read.columns[0].data
  assert.equal(cards.length, 2)
  assert.equal(cards.find((c: { id: string }) => c.id === first.id).lane.name, 'Решения')
  assert.equal(cards.find((c: { id: string }) => c.id === second.id).lane, null)
  assert.equal((await ivan.send(url)).statusCode, 404)
  assert.equal((await ivan.send(project + '/boards')).json().data.length, 1)
  assert.equal((await anna.send(url + '/rank', move(first.id, false, second.id))).statusCode, 200)
  await withTenant(db, smoke.north, (tx) =>
    sql`update public.filters set owner_id=${smoke.ivan}::uuid where id=${filter.id}::uuid`.execute(tx),
  )
  assert.equal((await anna.send(url)).statusCode, 404)
  assert.equal((await anna.send(url + '/rank', move(first.id, false, second.id, 2))).statusCode, 404)
  assert.equal((await anna.send(project + '/boards')).json().data.length, 1)
})

test('B3-04 P1-03: publishing a workflow refreshes every project board and keeps a custom two-column layout', async (t) => {
  const { setup: workflow, post: command } = await import('../fixtures/workflow.js')
  const { anna, p, draft, create, status } = await workflow(t)
  const card = await create(1)
  const body = {
    name: 'Без промежуточных статусов',
    kind: 'KANBAN',
    project_id: p.id,
    columns: [
      { name: 'Дела', status_ids: [status('TODO')] },
      { name: 'Готово', status_ids: [status('DONE')] },
    ],
  }
  const other = await anna.send('/boards', post(body))
  assert.equal(other.statusCode, 201, other.body)
  const url = '/boards/' + other.json().id
  const primary = '/boards/' + p.board_id
  const configured = await anna.send(primary, put({ ...body, name: 'Основная очередь' }))
  assert.equal(configured.statusCode, 200, configured.body)
  const d = await draft()
  const result = await anna.send('/drafts/' + d.id + '/publish', command({}, d.version))
  assert.equal(result.statusCode, 200, result.body)
  const view = (await anna.send(url)).json()
  assert.equal(view.version, 2)
  assert.equal(view.columns.length, 2)
  assert.equal(view.columns[0].data[0].id, card.id)
  assert.deepEqual(view.unmapped_statuses.map((s: { code: string }) => s.code).sort(), ['DOING', 'REVIEW'])
  const main = (await anna.send('/boards/' + p.board_id)).json()
  assert.equal(main.columns.length, 2)
  assert.equal(main.unmapped_statuses.length, 2)
})

test('P1-05 P4-01: backlog groups all FIX versions together without duplicating cards or grouping by AFFECTS', async (t) => {
  const { anna, ivan, make, add } = await setup(t)
  const board = await make()
  const release = async (name: string) => (await anna.send(project + '/releases', post({ name }))).json().id
  const a = await release('2.1'),
    b = await release('2.2'),
    c = await release('2.3')
  const issue = await add('Несколько исправлений')
  const linked = await anna.send(
    '/issues/' + issue.id + '/releases',
    put({ fix_ids: [c, b], affects_ids: [a] }),
  )
  assert.equal(linked.statusCode, 200, linked.body)
  assert.equal((await ivan.send(board + '/rank', move(issue.id, true))).statusCode, 200)
  const result = await ivan.send(board + '?view=BACKLOG&group_by=VERSION')
  assert.equal(result.statusCode, 200, result.body)
  const col = result.json().columns[0]
  assert.equal(col.data.length, 1)
  assert.equal(col.data[0].lane.name, '2.2 · 2.3')
  assert.ok(!result.body.includes(a))
  assert.equal((await ivan.send(board + '?group_by=VERSION')).statusCode, 422)
})
