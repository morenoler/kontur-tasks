import { test } from 'node:test'
import assert from 'node:assert/strict'
import { smokeProjects } from '../../packages/db/src/seed-projects.js'
import type { Dashboard } from '../../packages/contracts/src/dashboards.js'
import { setup, post, project } from '../fixtures/sprints.js'
import { smoke, type Browser } from '../fixtures/api.js'

const base = '/dashboards'
const pages = base + '?project_id=' + smokeProjects.north
const edit = (name: string, version = 1) => ({ method: 'PUT' as const, version, body: { name } })
const remove = (version = 1) => ({ method: 'DELETE' as const, version })
async function starter(user: Browser) {
  const found = (await user.send(pages)).json().data.find((d: Dashboard) => d.is_default)
  assert.ok(found)
  return base + '/' + found.id
}

test('P5-07 B2-06: archived dashboards leave active lists, remain readable and refuse all changes until restore', async (t) => {
  const { anna } = await setup(t)
  const initial = await starter(anna)
  const created = await anna.send(
    base,
    post({ name: 'Показатели отдела', project_id: smokeProjects.north, visibility: 'PROJECT', widgets: [] }),
  )
  assert.equal(created.statusCode, 201, created.body)
  const path = base + '/' + created.json().id
  const archive = await anna.send(project + '/archive', { method: 'POST', version: 1 })
  assert.equal(archive.statusCode, 200, archive.body)
  const list = (await anna.send(pages)).json()
  assert.deepEqual(list.data, [])
  for (const url of [path, initial]) {
    const direct = await anna.send(url)
    assert.equal(direct.statusCode, 200)
    assert.equal(direct.json().role, 'VIEW')
    assert.equal((await anna.send(url + '/review', post({ sources: [] }))).statusCode, 403)
    assert.equal((await anna.send(url, edit('Запись в архиве'))).statusCode, 409)
    assert.equal((await anna.send(url, remove())).statusCode, 409)
    assert.equal((await anna.send(url)).json().version, 1)
  }
  assert.equal(
    (await anna.send(project + '/restore', { method: 'POST', version: archive.json().version })).statusCode,
    200,
  )
  assert.equal((await anna.send(pages)).json().data.length, 2)
  assert.equal((await anna.send(path, edit('После восстановления'))).statusCode, 200)
  assert.equal((await anna.send(path, remove(2))).statusCode, 204)
})

test('P5-07: startup layout stays available even to readers after the owner requests removal', async (t) => {
  const { anna, ivan } = await setup(t)
  const initial = await starter(anna)
  assert.equal((await anna.send(initial)).json().role, 'OWNER')
  assert.equal((await anna.send(initial, remove())).statusCode, 403)
  assert.equal(await starter(ivan), initial)
  assert.equal((await anna.send(initial)).json().version, 1)
})

test('B1-04 P5-07: delegated project configuration is reflected on the dashboard and disappears when revoked', async (t) => {
  const { anna, ivan } = await setup(t)
  const initial = await starter(ivan)
  const scheme = project + '/permission-scheme'
  const ability = () => ivan.send(initial).then((response) => response.json().role)
  const grant = (effect: string, version: number) =>
    anna.send(scheme, {
      method: 'PUT',
      version,
      body: {
        bindings: [],
        grants: [{ subject: { user_id: smoke.ivan }, action: 'project.configure', effect }],
      },
    })
  assert.equal(await ability(), 'VIEW')
  const allowed = await grant('ALLOW', 1)
  assert.equal(allowed.statusCode, 200, allowed.body)
  assert.equal(await ability(), 'EDIT')
  assert.equal((await ivan.send(initial, edit('Для команды'))).statusCode, 200)
  const denied = await grant('DENY', allowed.json().version)
  assert.equal(denied.statusCode, 200, denied.body)
  assert.equal(await ability(), 'VIEW')
  assert.equal((await ivan.send(initial, edit('Ещё правка', 2))).statusCode, 403)
  assert.equal((await anna.send(initial)).json().name, 'Для команды')
})

test('B1-04 P5-07: project ownership alone does not retain edit rights after a role change', async (t) => {
  const { anna, ivan } = await setup(t)
  const initial = await starter(anna)
  const update = await anna.send(project + '/members', {
    method: 'PUT',
    version: 1,
    body: {
      members: [
        { user_id: smoke.ivan, role: 'project_admin' },
        { user_id: smoke.anna, role: 'viewer' },
      ],
    },
  })
  assert.equal(update.statusCode, 200, update.body)
  assert.equal((await anna.send(initial)).json().role, 'VIEW')
  assert.equal((await ivan.send(initial)).json().role, 'EDIT')
  assert.equal((await anna.send(initial, edit('Из старой вкладки'))).statusCode, 403)
  assert.equal((await ivan.send(initial, edit('Новая команда'))).statusCode, 200)
  assert.equal((await anna.send(initial)).json().name, 'Новая команда')
})
