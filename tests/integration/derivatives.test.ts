import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup, project, post, step, members, start } from '../fixtures/sprints.js'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import { withTenant } from '../../packages/db/src/index.js'
import { smoke } from '../fixtures/api.js'

const dest = (board_id: string, board_version = 1) => ({ kind: 'BACKLOG', board_id, board_version })
const pair = (source: number, created: number) => ({ source, created })
const url = (issue: { id: string }) => '/issues/' + issue.id
test('W1-07 AC-W1-03: split exactly eight points into five and three; reject a surplus without consuming a number or editing the parent', async (t) => {
  const { anna, add, board, child, epic, db } = await setup(t)
  const parent = await add('Платежи', null, { type_id: epic })
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Проверка', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const card = await add('Разобрать оплату', 8, {
    parent_id: parent.id,
    description: 'Важное замечание',
    security_level_id: level.id,
  })
  const task = await add('Чек', null, { parent_id: card.id, type_id: child })
  const split = (source: number, created: number) =>
    post(
      {
        summary: 'Проверить списание',
        estimates: { points: pair(source, created) },
        destination: dest(board),
      },
      card.version,
    )
  const path = url(card) + '/split'
  assert.equal((await anna.send(path, split(5, 4))).statusCode, 422)
  assert.equal((await anna.send(url(task) + '/split', split(5, 3))).statusCode, 422)
  assert.equal((await anna.send(url(parent) + '/split', split(5, 3))).statusCode, 422)
  assert.equal((await anna.send(url(card))).json().points, 8)
  const command = split(5, 3)
  const result = await anna.send(path, command)
  assert.equal(result.statusCode, 201, result.body)
  const { source_key, issue } = result.json()
  assert.equal(source_key, card.key)
  assert.equal(issue.points, 3)
  assert.equal(issue.key, 'SHOP-' + (Number(task.key.split('-')[1]) + 1))
  assert.equal(issue.status.category, 'TODO')
  assert.equal(issue.type_id, card.type_id)
  assert.equal(issue.parent_id, parent.id)
  assert.equal(issue.security_level_id, level.id)
  assert.equal(issue.description, card.description)
  assert.deepEqual(issue.children, [])
  assert.equal(issue.spent_seconds, 0)
  assert.deepEqual((await anna.send(path, command)).json(), result.json())
  const current = (await anna.send(url(card))).json()
  assert.equal(current.points, 5)
  assert.equal(current.children[0].id, task.id)
  assert.equal((await anna.send(path, split(2, 6))).statusCode, 412)
  const rows = await withTenant(db, smoke.north, (tx) => tx.selectFrom('issues').select('id').execute())
  assert.equal(rows.length, 4)
})

test('W1-07 P2-02: exact decimal and second conservation, stale sprint version and unrelated boards roll back the entire split', async (t) => {
  const { anna, ivan, add, board, make, plan } = await setup(t)
  const card = await add('Два этапа', 0.3, { original_seconds: 361, remaining_seconds: 120 })
  const sprint = await plan('Отладка')
  const other = await make({ name: 'Отдельная' })
  const sprint_id = sprint.split('/').at(-1)!
  const estimates = {
    points: pair(0.1, 0.2),
    original_seconds: pair(300, 61),
    remaining_seconds: pair(0, 120),
  }
  const create = (destination: unknown, values: unknown = estimates) =>
    post({ summary: 'Второй этап', destination, estimates: values }, 1)
  const location = { ...dest(board), kind: 'SPRINT', sprint_id, sprint_version: 1 }
  const path = url(card) + '/split'
  assert.equal((await anna.send(path, create(location, { points: pair(0.1, 0.2) }))).statusCode, 422)
  assert.equal(
    (await anna.send(path, create(location, { ...estimates, remaining_seconds: pair(1, 120) }))).statusCode,
    422,
  )
  assert.equal((await anna.send(path, create({ ...location, sprint_version: 9 }))).statusCode, 412)
  assert.equal((await anna.send(path, create({ ...location, board_id: other }))).statusCode, 409)
  assert.equal((await ivan.send(path, create(location))).statusCode, 403)
  const result = await anna.send(path, create(location))
  assert.equal(result.statusCode, 201, result.body)
  const issue = result.json().issue
  assert.equal(issue.points, 0.2)
  assert.equal(issue.original_seconds, 61)
  assert.equal(issue.remaining_seconds, 120)
  const current = (await anna.send(url(card))).json()
  assert.equal(current.remaining_seconds, 0)
  assert.equal(current.points, 0.1)
  const first = (await anna.send(sprint)).json()
  assert.equal(first.version ?? first.sprint.version, 2)
  await anna.send(sprint + '/start', start(2))
  const unestimated = await add('Нет оценки')
  const active = await anna.send(url(unestimated) + '/split', create({ ...location, sprint_version: 3 }, {}))
  assert.equal(active.statusCode, 201, active.body)
  assert.equal(active.json().issue.points, null)
  assert.equal(
    (
      await anna.send(
        url(issue) + '/split',
        create(dest(board), {
          points: pair(0.1, 0.1),
          original_seconds: pair(1, 60),
          remaining_seconds: pair(50, 70),
        }),
      )
    ).statusCode,
    409,
  )
})

test('W1-07 P1-05: Kanban must have an enabled backlog and an explicit placement, Scrum rejects a card in any sprint', async (t) => {
  const { anna, ivan, board, add, make, plan } = await setup(t)
  const kanban = await make({ kind: 'KANBAN', layout: { backlog: true } })
  const disabled = await make({ kind: 'KANBAN' })
  const card = await add('Сверка', 8)
  const cmd = (id: string, v = 1) =>
    post({ summary: 'Новая часть', estimates: { points: pair(5, 3) }, destination: dest(id, v) }, 1)
  const path = url(card) + '/split'
  assert.equal((await anna.send(path, cmd(disabled))).statusCode, 422)
  assert.equal((await anna.send(path, cmd(kanban))).statusCode, 409)
  const rank = await ivan.send('/boards/' + kanban + '/rank', {
    method: 'PUT',
    body: { issue_id: card.id, in_backlog: true },
    version: 1,
  })
  assert.equal(rank.statusCode, 200, rank.body)
  assert.equal((await ivan.send(path, cmd(kanban))).statusCode, 412)
  const created = await ivan.send(path, cmd(kanban, 2))
  assert.equal(created.statusCode, 201, created.body)
  const copy = created.json().issue
  const backlog = (await anna.send('/boards/' + kanban + '?view=BACKLOG')).json()
  assert.ok(backlog.columns.some((c: { data: IssueDetail[] }) => c.data.some((i) => i.id === copy.id)))
  const target = await plan('Планирование')
  assert.equal((await anna.send(target + '/members', members([copy.id]))).statusCode, 200)
  assert.equal(
    (
      await anna.send(
        url(copy) + '/split',
        post({ summary: 'Ещё раз', estimates: { points: pair(1, 2) }, destination: dest(board) }, 1),
      )
    ).statusCode,
    409,
  )
})

test('W1-07 W1-06: clone resets workflow and effort, optionally maps subtask edges and keeps external directions', async (t) => {
  const { anna, ivan, login, add, child } = await setup(t)
  const a = await add('Работа', 8, { description: 'Сохранить текст', original_seconds: 3600 })
  const b = await add('Первая подзадача', null, { type_id: child, parent_id: a.id })
  const c = await add('Вторая подзадача', null, { type_id: child, parent_id: a.id })
  const neighbor = await add('Связанная задача')
  await step(anna, a, 'DOING')
  async function link(src: IssueDetail, dst: IssueDetail, kind: string) {
    const version = (await anna.send(url(src))).json().version
    const result = await anna.send(url(src) + '/links', post({ target_id: dst.id, kind }, version))
    assert.equal(result.statusCode, 201, result.body)
  }
  await link(neighbor, a, 'BLOCKS')
  await link(a, b, 'DUPLICATES')
  await link(b, c, 'RELATES')
  const path = url(a) + '/clone'
  const current = (await anna.send(url(a))).json()
  const base = { summary: 'Следующая работа', include: [] }
  const simple = await ivan.send(path, post(base, current.version))
  assert.equal(simple.statusCode, 201, simple.body)
  const fresh = simple.json().issue
  assert.notEqual(fresh.key, a.key)
  assert.equal(fresh.status.category, 'TODO')
  assert.equal(fresh.description, a.description)
  assert.equal(fresh.priority_id, a.priority_id)
  assert.equal(fresh.original_seconds, null)
  assert.equal(fresh.vote_count, 0)
  assert.deepEqual(fresh.children, [])
  assert.deepEqual(fresh.links, [])
  const request = post({ summary: 'Копия с дочерними', include: ['SUBTASKS', 'LINKS'] }, current.version)
  const response = await anna.send(path, request)
  assert.equal(response.statusCode, 201, response.body)
  const copy = response.json().issue
  assert.equal(copy.links.length, 2)
  assert.equal(copy.children.length, 2)
  const [first, second] = copy.children
  assert.deepEqual([first.summary, second.summary], [b.summary, c.summary])
  const external = copy.links.find((e: { kind: string }) => e.kind === 'BLOCKS')
  assert.equal(external.direction, 'INCOMING')
  assert.equal(external.issue.id, neighbor.id)
  const internal = copy.links.find((e: { kind: string }) => e.kind === 'DUPLICATES')
  assert.equal(internal.issue.id, first.id)
  const detail = (await anna.send(url(first))).json()
  assert.equal(detail.parent_id, copy.id)
  assert.ok(detail.links.some((l: { issue: { id: string } }) => l.issue.id === second.id))
  assert.equal((await anna.send(url(b))).json().parent_id, a.id)
  assert.deepEqual((await anna.send(path, request)).json(), response.json())
  assert.equal((await anna.send(path, post(base, 1))).statusCode, 412)
  const viewer = await login('elena@north.test')
  assert.equal((await viewer.send(path, post(base, current.version))).statusCode, 403)
  const sibling = await anna.send(url(b) + '/clone', post(base, (await anna.send(url(b))).json().version))
  assert.equal(sibling.json().issue.parent_id, a.id)
})

test('W1-07: a second clone retains child order across identical creation times and two-digit numbers', async (t) => {
  const { anna, add, child } = await setup(t)
  const parent = await add('Список для копирования')
  const expected = Array.from({ length: 12 }, (_, i) => 'Шаг ' + (i + 1))
  for (const summary of expected) await add(summary, null, { type_id: child, parent_id: parent.id })
  let source = parent
  for (let n = 0; n < 2; n++) {
    const result = await anna.send(
      url(source) + '/clone',
      post({ summary: 'Копия ' + n, include: ['SUBTASKS'] }, source.version),
    )
    assert.equal(result.statusCode, 201, result.body)
    source = result.json().issue
    assert.deepEqual(
      source.children.map((row) => row.summary),
      expected,
    )
  }
})
