import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
const project = '/projects/' + smokeProjects.north
const list = project + '/components'
const post = (body: unknown) => ({ method: 'POST' as const, body, key: randomUUID() })
const patch = (body: unknown, version = 1) => ({ method: 'PATCH' as const, body, version, key: randomUUID() })
const component = (id: string) => '/components/' + id

async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test'),
    elena = await f.login('elena@north.test')
  const add = async (name: string, lead_id: string | null, auto_assign = true) => {
    const cmd = post({ name, lead_id, auto_assign, active: true })
    const response = await anna.send(list, cmd)
    assert.equal(response.statusCode, 201, response.body)
    assert.deepEqual((await anna.send(list, cmd)).json(), response.json())
    assert.ok(response.headers.location?.endsWith(component(response.json().id)))
    return response.json()
  }
  const create = (extra: Record<string, unknown> = {}) =>
    anna.send(
      project + '/issues',
      post({ summary: 'Проверить интеграцию', type_id: smokeProjects.bug, ...extra }),
    )
  return { ...f, anna, ivan, elena, create, add }
}

test('W1-09 B1-04 A3-04: project-scoped directory, permissions, stable pages, deactivation and audit', async (t) => {
  const { anna, ivan, elena, add, create, db } = await setup(t)
  const a = await add('Почта', smoke.ivan)
  const b = await add('Интерфейс', null, false)
  assert.equal((await ivan.send(list, post({ name: 'Сеть' }))).statusCode, 403)
  assert.equal((await elena.send(component(a.id), patch({ name: 'Службы' }))).statusCode, 403)
  assert.equal((await anna.send(list, post({ name: '  ПОЧТА  ' }))).statusCode, 409)
  assert.equal((await anna.send(list, post({ name: 'Прочее', lead_id: smoke.elena }))).statusCode, 422)
  assert.equal((await anna.send(list, post({ name: '   ' }))).statusCode, 422)
  const page = (await elena.send(list + '?limit=1')).json()
  assert.equal(page.has_more, true)
  const next = (await elena.send(list + '?limit=1&cursor=' + encodeURIComponent(page.next_cursor))).json()
  assert.equal(next.has_more, false)
  assert.deepEqual([page.data[0].id, next.data[0].id].sort(), [a.id, b.id].sort())
  const cmd = patch({ name: 'Рассылки', active: false })
  const updated = await anna.send(component(a.id), cmd)
  assert.equal(updated.statusCode, 200, updated.body)
  assert.equal(updated.json().version, 2)
  assert.deepEqual((await anna.send(component(a.id), cmd)).json(), updated.json())
  assert.equal((await anna.send(component(a.id), patch({ active: true }))).statusCode, 412)
  assert.equal((await anna.send(component(b.id), patch({ name: 'РАССЫЛКИ' }))).statusCode, 409)
  assert.equal((await create({ component_ids: [a.id] })).statusCode, 422)
  assert.equal((await anna.send(component(a.id), patch({ active: true }, 2))).statusCode, 200)
  await withTenant(db, smoke.north, async (tx) => {
    const audit = await tx.selectFrom('audit_log').selectAll().where('target_id', '=', a.id).execute()
    assert.equal(audit.length, 3)
  })
})

test('W1-09 W1-04 B1-05: ordered assignment, explicit null and fallback on inaccessible component lead', async (t) => {
  const { anna, add, create } = await setup(t)
  const ivan = await add('Склад', smoke.ivan)
  const annaTeam = await add('Маркетинг', smoke.anna)
  const other = await add('Без назначения', smoke.ivan, false)
  const leads = async (fields: Record<string, unknown>, expected: string | null) => {
    const response = await create(fields)
    assert.equal(response.statusCode, 201, response.body)
    assert.equal(response.json().assignee_id, expected)
    return response.json()
  }
  await leads({}, null)
  assert.equal((await anna.send(project, patch({ default_assignee_id: smoke.elena }))).statusCode, 422)
  const configured = await anna.send(project, patch({ default_assignee_id: smoke.anna }))
  assert.equal(configured.statusCode, 200, configured.body)
  assert.equal(configured.json().default_assignee_id, smoke.anna)
  await leads({}, smoke.anna)
  const ordered = [ivan.id, annaTeam.id]
  const created = await leads({ component_ids: ordered }, smoke.ivan)
  assert.deepEqual(
    created.components.map((x: { id: string }) => x.id),
    ordered,
  )
  await leads({ component_ids: ordered.toReversed() }, smoke.anna)
  await leads({ component_ids: [other.id, ivan.id] }, smoke.anna)
  await leads({ component_ids: ordered, assignee_id: null }, null)
  await leads({ component_ids: ordered, assignee_id: smoke.anna }, smoke.anna)
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Закрыто', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const parent = await leads({ component_ids: ordered, security_level_id: level.id }, smoke.anna)
  const sub = (await anna.send(project)).json().types.find((x: { level: number }) => x.level === -1)
  await leads({ component_ids: ordered, parent_id: parent.id, type_id: sub.id }, smoke.anna)
  const clear = await anna.send(project, patch({ default_assignee_id: null }, 2))
  assert.equal(clear.statusCode, 200)
  await leads({ component_ids: ordered, security_level_id: level.id }, null)
})

test('W1-09 A3-03: Unicode labels, ordered relations, inactive links and an invalid component roll back together', async (t) => {
  const { anna, add, create } = await setup(t)
  const a = await add('Интеграция', smoke.ivan)
  const b = await add('Тарифы', null, false)
  for (const labels of [
    ['платёж', 'ПЛАТЁЖ'],
    [''],
    ['два слова'],
    ['x\ty'],
    ['x'.repeat(65)],
    ['Се\u0308мга', 'Сёмга'],
  ]) {
    assert.equal((await create({ labels })).statusCode, 422)
  }
  const other = await anna.send(
    '/projects',
    post({ name: 'Архив', kind: 'SOFTWARE', key: 'ANOTHER', template: 'STANDARD' }),
  )
  const foreign = (
    await anna.send('/projects/' + other.json().id + '/components', post({ name: 'Чужое' }))
  ).json()
  assert.ok(foreign.id)
  for (const component_ids of [[a.id, a.id], [foreign.id], [randomUUID()]]) {
    assert.equal((await create({ component_ids })).statusCode, 422)
  }
  const labels = ['🌐'.repeat(64), 'Срочно']
  const res = await create({ component_ids: [a.id, b.id], labels, flagged: true })
  assert.equal(res.statusCode, 201, res.body)
  assert.deepEqual(res.json().labels.sort(), labels.sort())
  const path = '/issues/' + res.json().id
  const failed = await anna.send(
    path,
    patch({ labels: [], component_ids: [foreign.id], summary: 'Не записывать' }),
  )
  assert.equal(failed.statusCode, 422)
  const saved = (await anna.send(path)).json()
  assert.equal(saved.summary, res.json().summary)
  assert.deepEqual(saved.labels, res.json().labels)
  assert.equal((await anna.send(component(a.id), patch({ active: false }))).statusCode, 200)
  const update = await anna.send(path, patch({ component_ids: [b.id, a.id], labels: ['Проверка'] }))
  assert.equal(update.statusCode, 200, update.body)
  assert.deepEqual(update.json().labels, ['Проверка'])
  assert.equal(update.json().components[1].active, false)
  assert.equal(update.json().assignee_id, smoke.ivan)
  assert.equal(update.json().flagged, true)
  assert.equal((await anna.send(path, patch({ labels: ['Проверка'] }, 2))).json().version, 2)
  const cleared = await anna.send(path, patch({ labels: [], component_ids: [] }, 2))
  assert.equal(cleared.statusCode, 200)
  assert.deepEqual(cleared.json().labels, [])
  assert.deepEqual(cleared.json().components, [])
  const history = (await anna.send(path + '/history')).json()
  assert.ok(
    history.data.some(
      (item: { changes: { labels?: unknown; components?: unknown } }) =>
        item.changes.labels && item.changes.components,
    ),
  )
})
