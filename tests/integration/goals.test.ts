import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { apiFixture, smoke, type Browser } from '../fixtures/api.js'
import { seedIssues } from '../../packages/db/src/seed-issues.js'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { Goal, Team, GoalNotice, GoalUpdate, GoalLinkInput } from '../../packages/contracts/src/goals.js'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'

const project = '/projects/' + p.north
const post = (body: unknown, version?: number) => ({
  method: 'POST' as const,
  key: randomUUID(),
  body,
  version,
})
const put = (body: unknown, version?: number) => ({ ...post(body, version), method: 'PUT' as const })
const patch = (body: unknown, version = 1) => ({ ...post(body, version), method: 'PATCH' as const })
const base = { name: 'Обработка заявок', start_date: '2027-01-01', end_date: '2027-03-31' }
const scale = { unit: 'мин', baseline: 30, target: 10, current: 20 }
const grants = '/organization/grants'
const manager = { action: 'goal.manage', effect: 'ALLOW', subject: { user_id: smoke.ivan } }
const subscribe = () => put({ subscribed: true })
const inbox = '/goal-updates'
const ok = async <T>(
  browser: Browser,
  path: string,
  options?: Parameters<Browser['send']>[1],
  code = 200,
) => {
  const response = await browser.send(path, options)
  assert.equal(response.statusCode, code, response.body)
  return response.json<T>()
}
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedIssues(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test'),
    owner = await f.login('owner@north.test')
  const team = (data: Record<string, unknown> = {}) =>
    ok<Team>(anna, '/teams', post({ name: 'Доставка', ...data }), 201)
  const goal = (data: Record<string, unknown> = {}) =>
    ok<Goal>(anna, '/goals', post({ ...base, ...data }), 201)
  const epic = async () => {
    const type = (await ok<ProjectDetail>(anna, project)).types.find((r) => r.level === 1)!
    return ok<IssueDetail>(
      anna,
      project + '/issues',
      post({
        summary: 'Закрытый проект Сатурн',
        type_id: type.id,
        labels: ['Saturn'],
        start_date: '2027-04-01',
        due_date: '2027-04-30',
      }),
      201,
    )
  }
  return { ...f, anna, ivan, owner, team, goal, epic }
}

test('X3-03: команда, владелец, доступ к доске, пагинация и изоляция организаций', async (t) => {
  const { anna, ivan, owner, team } = await setup(t)
  const board_id = (await ok<{ data: { id: string }[] }>(anna, project + '/boards')).data[0]!.id
  for (const body of [
    { name: '' },
    { name: 'Тест', member_ids: [smoke.ivan, smoke.ivan] },
    { name: 'Тест', member_ids: [smoke.pavel] },
    { name: 'Тест', member_ids: [smoke.automation] },
  ])
    assert.equal((await anna.send('/teams', post(body))).statusCode, 422)
  assert.equal((await ivan.send('/teams', post({ name: 'Тест', owner_id: smoke.anna }))).statusCode, 403)
  assert.equal((await owner.send('/teams', post({ name: 'Тест', board_id }))).statusCode, 404)
  const first = await team({ board_id, member_ids: [smoke.ivan, smoke.owner] })
  assert.deepEqual(first.member_ids, [smoke.anna, smoke.ivan, smoke.owner])
  assert.equal(first.can_edit, true)
  const path = '/teams/' + first.id
  assert.equal((await ok<Team>(owner, path)).board_id, null)
  assert.equal((await ok<Team>(ivan, path)).board_id, board_id)
  assert.equal((await ok<Team>(ivan, path)).can_edit, false)
  assert.equal((await ivan.send(path, patch({ name: 'Новая' }))).statusCode, 403)
  assert.equal((await anna.send('/teams', post({ name: first.name }))).statusCode, 409)
  const second = await team({ name: 'Другая команда' })
  const start = await ok<{ next_cursor: string; data: Team[] }>(ivan, '/teams?limit=1')
  const next = await ok<{ data: Team[] }>(
    ivan,
    '/teams?limit=1&cursor=' + encodeURIComponent(start.next_cursor),
  )
  assert.deepEqual([...start.data, ...next.data].map((t) => t.id).sort(), [first.id, second.id].sort())
  const updated = await ok<Team>(
    anna,
    path,
    patch({ name: 'Поставка', owner_id: smoke.ivan, description: 'Сборка' }),
  )
  assert.equal(updated.owner_id, smoke.ivan)
  assert.equal((await ivan.send(path, patch({ board_id: null }))).statusCode, 412)
  const transferred = await ok<Team>(ivan, path, patch({ board_id: null, member_ids: [] }, 2))
  assert.deepEqual(transferred.member_ids, [smoke.ivan])
  assert.equal(transferred.board_id, null)
  owner.tenant = smoke.south
  assert.equal((await owner.send(path)).statusCode, 404)
  assert.equal((await owner.send(path, patch({ name: 'Другая' }))).statusCode, 404)
  assert.deepEqual((await owner.send('/teams')).json().data, [])
})

test('X3-03: числовая шкала в обе стороны, защита диапазона и конкурирующие правки', async (t) => {
  const { anna, ivan, owner, goal } = await setup(t)
  for (const change of [
    { end_date: '2025-01-01' },
    { labels: ['a', 'a'] },
    { ...scale, current: null },
    { start_date: '2027-02-29' },
  ])
    assert.equal((await anna.send('/goals', post({ ...base, ...change }))).statusCode, 422)
  assert.equal((await anna.send('/goals', post({ ...base, owner_id: smoke.ivan }))).statusCode, 403)
  const result = await goal(scale)
  assert.equal(result.progress, 0.5)
  assert.equal(result.display_percent, 50)
  assert.equal(result.can_edit, true)
  const path = '/goals/' + result.id
  assert.equal((await ok<Goal>(owner, path)).can_edit, false)
  assert.equal((await ivan.send(path, patch({ state: 'DONE' }))).statusCode, 403)
  const below = await ok<Goal>(anna, path, patch({ current: 40 }))
  assert.equal(below.progress, -0.5)
  assert.equal(below.display_percent, 0)
  const above = await ok<Goal>(anna, path, patch({ current: 5 }, 2))
  assert.equal(above.progress, 1.25)
  assert.equal(above.display_percent, 100)
  const zero = await ok<Goal>(anna, path, patch({ target: 30 }, 3))
  assert.equal(zero.progress, null)
  assert.equal(zero.display_percent, null)
  const increasing = await ok<Goal>(anna, path, patch({ target: 50, current: 35 }, 4))
  assert.equal(increasing.progress, 0.25)
  const attempts = await Promise.all(['AT_RISK', 'DONE'].map((state) => anna.send(path, patch({ state }, 5))))
  assert.deepEqual(attempts.map((r) => r.statusCode).sort(), [200, 412])
  const empty = await ok<Goal>(
    anna,
    path,
    patch({ unit: null, baseline: null, current: null, target: null }, 6),
  )
  assert.equal(empty.progress, null)
  assert.equal(
    (await anna.send(path + '/updates', post({ body: 'Нет шкалы', current: 100 }, 7))).statusCode,
    422,
  )
  owner.tenant = smoke.south
  assert.equal((await owner.send(path)).statusCode, 404)
})

test('X3-03: цель команды, выдача и отзыв goal.manage не меняют права проекта', async (t) => {
  const { anna, ivan, team, goal, owner } = await setup(t)
  const group = await team({ member_ids: [smoke.owner] })
  const initial = await goal({ team_id: group.id })
  const path = '/goals/' + initial.id
  assert.equal((await ivan.send(path)).statusCode, 404)
  assert.equal((await ivan.send('/goals', post({ ...base, team_id: group.id }))).statusCode, 404)
  assert.equal((await owner.send(path, patch({ name: 'Правка' }))).statusCode, 403)
  assert.equal((await ivan.send('/goals?team_id=' + group.id)).json().data.length, 0)
  await ok(anna, grants, put({ grants: [manager] }, 1))
  assert.equal((await ok<Goal>(ivan, path)).can_edit, true)
  const other = await ok<Goal>(
    ivan,
    '/goals',
    post({ ...base, team_id: group.id, owner_id: smoke.owner }),
    201,
  )
  assert.equal(other.owner_id, smoke.owner)
  const start = await ok<{ data: Goal[]; next_cursor: string }>(ivan, '/goals?limit=1&team_id=' + group.id)
  const next = await ok<{ data: Goal[] }>(
    ivan,
    '/goals?limit=1&team_id=' + group.id + '&cursor=' + encodeURIComponent(start.next_cursor),
  )
  assert.deepEqual([...start.data, ...next.data].map((g) => g.id).sort(), [initial.id, other.id].sort())
  const action = patch({ description: 'Новая версия', state: 'AT_RISK' })
  const version = await ok<Goal>(ivan, path, action)
  assert.equal(version.state, 'AT_RISK')
  await ok(anna, grants, put({ grants: [] }, 2))
  assert.equal((await ivan.send(path, action)).statusCode, 404)
  assert.equal((await owner.send(project)).statusCode, 404)
  await ok(anna, path, patch({ team_id: null }, 2))
  assert.equal((await ok<Goal>(ivan, path)).can_edit, false)
  assert.equal((await ivan.send(path, action)).statusCode, 403)
})

test('X3-03 AC-X3-01: синхронизация главного эпика различается по читателю, отвязка прекращает обновления', async (t) => {
  const { anna, ivan, owner, goal, team, epic, db } = await setup(t)
  const group = await team({ member_ids: [smoke.ivan, smoke.owner] })
  const card = await goal({ team_id: group.id, labels: ['Своя'] })
  const primary = await epic()
  const issue = await ok<IssueDetail>(
    anna,
    project + '/issues',
    post({ summary: 'Отгрузка', type_id: p.bug }),
    201,
  )
  const path = '/goals/' + card.id
  const assign = path + '/links'
  const main: GoalLinkInput = {
    kind: 'EPIC',
    target_id: primary.id,
    primary: true,
    sync_name: true,
    sync_dates: true,
    sync_labels: true,
  }
  const job: GoalLinkInput = { kind: 'ISSUE', target_id: issue.id }
  const source: GoalLinkInput = { kind: 'PROJECT', target_id: p.north }
  for (const links of [
    [main, main],
    [job, job],
    [{ ...job, primary: true }],
    [{ ...source, sync_name: true }],
    [{ ...main, target_id: issue.id }],
    [{ ...job, target_id: primary.id }],
  ])
    assert.equal((await anna.send(assign, put({ links }, 1))).statusCode, 422)
  for (const link of [
    { ...source, target_id: p.south },
    { ...job, target_id: randomUUID() },
  ])
    assert.equal((await anna.send(assign, put({ links: [link] }, 1))).statusCode, 404)
  const linked = await ok<Goal>(anna, assign, put({ links: [main, job, source] }, 1))
  assert.equal(linked.name, primary.summary)
  assert.equal(linked.start_date, primary.start_date)
  assert.equal(linked.end_date, primary.due_date)
  assert.deepEqual(linked.labels, primary.labels)
  assert.equal(linked.links.length, 3)
  assert.equal((await ok<Goal>(ivan, path)).name, primary.summary)
  const hidden = await ok<Goal>(owner, path)
  assert.deepEqual(hidden.links, [])
  assert.equal(hidden.name, base.name)
  assert.deepEqual(hidden.labels, ['Своя'])
  assert.equal(hidden.start_date, base.start_date)
  assert.equal((await owner.send('/issues/' + primary.id)).statusCode, 404)
  const prior = (await ok<Goal>(anna, assign, put({ links: [main, job, source] }, 2))).links
  assert.deepEqual(prior, linked.links)
  assert.equal((await anna.send(path, patch({ name: 'Другое название' }, 3))).statusCode, 409)
  assert.equal((await anna.send(path, patch({ labels: [] }, 3))).statusCode, 409)
  await ok(
    anna,
    path,
    patch(
      {
        description: 'Первая итерация',
        name: linked.name,
        start_date: linked.start_date,
        end_date: linked.end_date,
        labels: linked.labels,
      },
      3,
    ),
  )
  const edit = { summary: 'Спутник Титан', labels: ['Titan'], due_date: '2027-05-01' }
  await ok(anna, '/issues/' + primary.id, patch(edit, primary.version))
  const synced = await ok<Goal>(anna, path)
  assert.equal(synced.name, edit.summary)
  assert.deepEqual(synced.labels, edit.labels)
  assert.equal(synced.end_date, edit.due_date)
  assert.equal((await ok<Goal>(owner, path)).name, base.name)
  const detached = await ok<Goal>(anna, assign, put({ links: [source] }, 4))
  assert.equal(detached.name, base.name)
  assert.equal(detached.start_date, base.start_date)
  assert.deepEqual(detached.labels, ['Своя'])
  await ok(anna, '/issues/' + primary.id, patch({ summary: 'Изменено позже' }, primary.version + 1))
  assert.deepEqual(await ok(anna, path), detached)
  await withTenant(db, smoke.north, async (tx) => {
    const row = await tx.selectFrom('goals').selectAll().where('id', '=', card.id).executeTakeFirstOrThrow()
    assert.equal(row.name, base.name)
    const audit = await tx.selectFrom('audit_log').selectAll().where('target_id', '=', card.id).execute()
    assert.ok(audit.length > 0)
    assert.ok(!JSON.stringify(audit).includes(primary.summary))
  })
})

test('X3-03 AC-X3-01: подписки, журнал, отзыв уровня безопасности и удаление участника без следов скрытых ссылок', async (t) => {
  const { anna, ivan, owner, team, goal, epic } = await setup(t)
  const primary = await epic()
  const group = await team({ member_ids: [smoke.ivan, smoke.owner] })
  const card = await goal({ ...scale, team_id: group.id })
  const path = '/goals/' + card.id
  const assign = path + '/links',
    history = path + '/updates',
    subscription = path + '/subscription'
  const main = { kind: 'EPIC', target_id: primary.id, primary: true, sync_name: true }
  await ok(anna, assign, put({ links: [main] }, 1))
  for (const user of [ivan, owner]) {
    await ok(user, subscription, subscribe())
    await ok(user, subscription, subscribe())
    assert.equal((await ok<Goal>(user, path)).subscribed, true)
  }
  const action = post({ body: 'Первая неделя', current: 12, state: 'AT_RISK' }, 2)
  const response = await anna.send(history, action)
  assert.equal(response.statusCode, 201, response.body)
  const first = response.json<GoalUpdate>()
  assert.ok(response.headers.location?.endsWith(history + '/' + first.id))
  assert.deepEqual(await ok(anna, history, action, 201), first)
  assert.deepEqual(await ok(ivan, history + '/' + first.id), first)
  assert.equal(first.links[0]!.name, primary.summary)
  assert.equal(first.current, 12)
  assert.equal(first.state, 'AT_RISK')
  assert.equal((await ok<Goal>(ivan, path)).progress, 0.9)
  assert.equal((await anna.send(history, post({ body: 'Повтор' }, 2))).statusCode, 412)
  assert.equal((await ivan.send(history, post({ body: 'Попытка' }, 3))).statusCode, 403)
  const second = await ok<GoalUpdate>(anna, history, post({ body: 'Вторая неделя' }, 3), 201)
  const paged = async (user: Browser, path: string) => {
    const a = await ok<{ data: unknown[]; next_cursor: string }>(user, path + '?limit=1')
    const b = await ok<{ data: unknown[]; has_more: boolean }>(
      user,
      path + '?limit=1&cursor=' + encodeURIComponent(a.next_cursor),
    )
    assert.equal(b.has_more, false)
    return [...a.data, ...b.data]
  }
  assert.deepEqual(await paged(ivan, history), [second, first])
  const entries = (await paged(ivan, inbox)) as GoalNotice[]
  assert.deepEqual(
    entries.map((n) => n.update),
    [second, first],
  )
  const item = inbox + '/' + entries[0]!.id
  assert.equal((await owner.send(item, patch({ read: true }))).statusCode, 404)
  const mark = patch({ read: true })
  const read = await ok<GoalNotice>(ivan, item, mark)
  assert.equal(read.read, true)
  assert.equal((await ivan.send(item, patch({ read: false }))).statusCode, 412)
  assert.equal((await ivan.send(inbox + '?unread_only=true')).json().data.length, 1)
  const level = await ok<{ id: string }>(
    anna,
    project + '/security-levels',
    post({ name: 'Расчёты', members: [{ role: 'project_admin' }] }),
    201,
  )
  await ok(anna, '/issues/' + primary.id, patch({ security_level_id: level.id }, primary.version))
  assert.equal((await ivan.send('/issues/' + primary.id)).statusCode, 404)
  assert.equal((await ivan.send(item, mark)).statusCode, 409)
  for (const user of [ivan, owner]) {
    for (const url of [path, '/goals', history, history + '/' + first.id, inbox]) {
      const content = await user.send(url)
      assert.equal(content.statusCode, 200)
      for (const value of [primary.id, primary.summary, primary.key])
        assert.ok(!content.body.includes(value), url)
    }
  }
  assert.equal((await ok<GoalUpdate>(anna, history + '/' + first.id)).links.length, 1)
  const updated = await ok<GoalNotice>(ivan, item, patch({ read: false }, 2))
  assert.deepEqual(updated.update.links, [])
  assert.equal((await ivan.send(history + '/' + randomUUID())).statusCode, 404)
  await ok(owner, subscription, put({ subscribed: false }))
  assert.equal((await ok<Goal>(owner, path)).subscribed, false)
  await ok(anna, history, post({ body: 'Итоги', state: 'DONE' }, 4), 201)
  assert.equal((await owner.send(inbox)).json().data.length, 2)
  assert.equal((await ivan.send(inbox)).json().data.length, 3)
  await ok(anna, '/teams/' + group.id, patch({ member_ids: [smoke.owner] }))
  assert.equal((await ivan.send(history)).statusCode, 404)
  assert.equal((await ivan.send(item, patch({ read: true }, 3))).statusCode, 404)
  assert.deepEqual((await ivan.send(inbox + '?limit=1')).json(), {
    data: [],
    has_more: false,
    next_cursor: null,
  })
  await ok(anna, assign, put({ links: [] }, 5))
  assert.deepEqual((await ok<GoalUpdate>(anna, history + '/' + first.id)).links, [])
  await ok(anna, assign, put({ links: [main] }, 6))
  assert.deepEqual((await ok<GoalUpdate>(anna, history + '/' + first.id)).links, [])
})
