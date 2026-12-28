import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Page } from '../../packages/contracts/src/client.js'
import type { Person, ProjectDetail } from '../../packages/contracts/src/types.js'
import type {
  DiscoveryConfig,
  DiscoveryProject,
  DiscoveryView,
} from '../../packages/contracts/src/discovery.js'
import { updateFeatures } from '../../packages/domain/src/features.js'
import { smoke } from '../fixtures/api.js'
import { discoveryFixture, discoveryProject, creator, contributor } from '../fixtures/discovery.js'
import { call, post, put } from '../fixtures/service-wire.js'

test('B2-02 S4-02: проект DISCOVERY получает собственные типы, роли, настройки и команду в границах организации', async (t) => {
  const f = await discoveryFixture(t)
  const { admin, writer, reader, project, root, initial } = f
  assert.equal(project.kind, 'DISCOVERY')
  assert.ok(project.types.some((t) => t.code === 'EPIC'))
  assert.deepEqual(initial.grants, [creator])
  assert.equal(initial.types.length, 3)
  const profile = await call<DiscoveryConfig>(writer, root)
  assert.deepEqual(
    [profile.can_contribute, profile.can_edit, profile.can_create, profile.can_manage],
    [true, false, false, false],
  )
  assert.deepEqual(profile.grants, [])
  assert.equal((await call<DiscoveryConfig>(reader, root)).can_contribute, false)
  await call(writer, root, put(f.settings, profile.version), 403)
  const second = await call<ProjectDetail>(admin, '/projects', post(discoveryProject('ALT')), 201)
  await call(writer, '/projects/' + second.id + '/discovery', {}, 404)
  const south = await f.login('pavel@south.test')
  south.tenant = smoke.south
  await call(south, root, {}, 404)
  const url = '/discovery/projects?limit=1&q=' + encodeURIComponent('продукт')
  const first = await call<Page<DiscoveryProject>>(admin, url)
  const more = await call<Page<DiscoveryProject>>(admin, url + '&cursor=' + first.next_cursor)
  assert.deepEqual([first.data[0]?.key, more.data[0]?.key], ['ALT', 'IDEA'])
  assert.deepEqual(
    (await call<Page<DiscoveryProject>>(writer, url)).data.map((p) => p.id),
    [project.id],
  )
  await call(writer, url + '&cursor=' + first.next_cursor, {}, 409)
  const people = root + '/members?limit=1'
  const one = await call<Page<Person>>(writer, people)
  const two = await call<Page<Person>>(writer, people + '&cursor=' + one.next_cursor)
  assert.notEqual(one.data[0]?.id, two.data[0]?.id)
  assert.deepEqual(
    (await call<Page<Person>>(writer, people + '&q=' + encodeURIComponent('ивАн'))).data.map((m) => m.id),
    [smoke.ivan],
  )
  for (const body of [
    { ...discoveryProject('E1'), kind: 'BUSINESS' },
    { ...discoveryProject('E2'), template: 'SERVICE' },
  ])
    await call(admin, '/projects', post(body), 422)
  await f.run(smoke.anna, (tx, ctx) => updateFeatures(tx, ctx, { profile: 'CORE' }, 1))
  await call(admin, root, {}, 403)
  await call(admin, '/projects', post(discoveryProject('NO')), 403)
})

test('S4-02: схема не принимает посторонних, не теряет тип при переименовании, повтор и чужая версия разделены', async (t) => {
  const f = await discoveryFixture(t)
  const { admin, root, settings, config } = f
  const type = config.types[0]!
  const revision = {
    ...settings,
    types: [
      { ...type, name: 'Эксперимент' },
      { name: 'Тест', active: true },
    ],
    grants: [creator, { ...contributor, allow_create: true }],
  }
  for (const invalid of [
    { grants: [contributor, contributor] },
    { grants: [{ ...creator, user_id: smoke.owner }] },
    { types: [{ ...type, active: false }] },
    { types: [{ ...type, id: randomUUID() }] },
    { types: [type, { ...type, name: 'Второй' }] },
    { types: [type, { name: type.name.toUpperCase(), active: true }] },
    { fields: [{ key: 'test', name: 'Тест', kind: 'CHOICE', options: [], required: true }] },
  ])
    await call(admin, root, put({ ...settings, ...invalid }, config.version), 422)
  const cmd = put(revision, config.version)
  const result = await call<DiscoveryConfig>(admin, root, cmd)
  assert.equal(result.types.find((t) => t.id === type.id)?.name, 'Эксперимент')
  assert.equal(result.types.filter((t) => t.active).length, 2)
  assert.equal(result.types.filter((t) => !t.active).length, 2)
  assert.deepEqual(await call(admin, root, cmd), result)
  await call(admin, root, put(revision, config.version), 412)
  assert.equal((await call<DiscoveryConfig>(f.writer, root)).can_create, true)
  await f.configure(settings, result.version)
  await call(admin, root, cmd, 409)
  await call(admin, '/projects/' + randomUUID() + '/discovery', {}, 404)
})

test('S4-02 S4-03: общие представления меняет только Creator, удалённый вид скрыт, повторная команда безопасна', async (t) => {
  const f = await discoveryFixture(t)
  const { admin, writer, root } = f
  const path = root + '/views'
  const data = { name: 'Матрица', layout: 'MATRIX', ordering: 'RICE', stage: 'NEW' }
  const command = post(data)
  await call(writer, path, command, 403)
  const view = await call<DiscoveryView>(admin, path, command, 201)
  assert.deepEqual(await call(admin, path, command, 201), view)
  const item = '/discovery/views/' + view.id
  await call(writer, item, put(data), 403)
  await call(admin, '/discovery/views/' + randomUUID(), put(data), 404)
  const next = await call<DiscoveryView>(admin, item, put({ ...data, ordering: 'MANUAL' }))
  assert.equal(next.version, 2)
  await call(admin, item, put(data), 412)
  await call(admin, path, post({ ...data, layout: 'STAGES' }), 201)
  const a = await call<Page<DiscoveryView>>(writer, path + '?limit=1')
  const b = await call<Page<DiscoveryView>>(writer, path + '?limit=1&cursor=' + a.next_cursor)
  assert.notEqual(a.data[0]?.id, b.data[0]?.id)
  const remove = { method: 'DELETE' as const, key: randomUUID(), version: next.version }
  assert.equal((await admin.send(item, remove)).statusCode, 204)
  assert.equal((await admin.send(item, remove)).statusCode, 204)
  await call(admin, item, put(data, next.version), 404)
  assert.deepEqual(
    (await call<Page<DiscoveryView>>(writer, path)).data.map((v) => v.layout),
    ['STAGES'],
  )
})
