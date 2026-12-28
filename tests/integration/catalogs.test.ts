import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import type { CatalogEntry } from '../../packages/contracts/src/dictionaries.js'
const post = (body: unknown) => ({ method: 'POST' as const, body })
const patch = (body: unknown, version = 1) => ({ method: 'PATCH' as const, version, body })
const input = { code: 'HOLD', name: 'Ждёт согласования', name_en: 'On hold', position: 8 }
const project = '/projects/' + smokeProjects.north
const create = { summary: 'На проверку', type_id: smokeProjects.bug }
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test')
  const entries = async (path: string) => {
    const result = await anna.send('/catalogs/' + path)
    assert.equal(result.statusCode, 200, result.body)
    return result.json<{ data: CatalogEntry[]; has_more: boolean; next_cursor: string | null }>()
  }
  return { ...f, anna, ivan, entries }
}
test('B3-06 A3-02 A3-03: all four catalogs have stable identifiers, scoped keyset paging, deactivation and usage', async (t) => {
  const { anna, ivan, entries } = await setup(t)
  for (const [kind, details] of Object.entries({
    types: { level: 0, parent_levels: [1] },
    statuses: { category: 'IN_PROGRESS' },
    priorities: {},
    resolutions: {},
  })) {
    const path = '/catalogs/' + kind
    assert.equal((await ivan.send(path)).statusCode, 403)
    assert.equal((await ivan.send(path, post({ ...input, ...details }))).statusCode, 403)
    const cmd = { ...post({ ...input, ...details }), key: randomUUID() }
    const result = await anna.send(path, cmd)
    assert.equal(result.statusCode, 201, result.body)
    const row = result.json<CatalogEntry>()
    assert.equal((await anna.send(path, cmd)).json().id, row.id)
    assert.equal((await anna.send(path, post({ ...input, ...details }))).statusCode, 409)
    assert.equal(row.active, true)
    assert.equal(row.version, 1)
    assert.deepEqual(row.usage, { issues: 0, projects: 0 })
    const active = await entries(kind + '?active=true')
    const filtered = await entries(kind + '?project_id=' + smokeProjects.north)
    assert.equal(
      active.data.some((x) => x.id === row.id),
      true,
    )
    assert.equal(
      filtered.data.some((x) => x.id === row.id),
      !['types', 'statuses'].includes(kind),
    )
    assert.equal((await anna.send(path + '?project_id=' + smokeProjects.south)).statusCode, 404)
    const page = await entries(kind + '?active=true&limit=1')
    assert.ok(page.next_cursor)
    const tail = await entries(kind + '?active=true&limit=1&cursor=' + page.next_cursor)
    assert.notEqual(tail.data[0]!.id, page.data[0]!.id)
    assert.equal((await anna.send(path + '?active=false&limit=1&cursor=' + page.next_cursor)).statusCode, 409)
    const item = path + '/' + row.id
    assert.equal((await anna.send(item, patch({ code: 'RENAME' }))).statusCode, 422)
    const updated = await anna.send(item, patch({ name: 'Приостановлено', position: 3 }))
    assert.equal(updated.json().name, 'Приостановлено')
    assert.equal(updated.json().version, 2)
    assert.equal((await anna.send(item, patch({ active: false }))).statusCode, 412)
    assert.equal((await anna.send(item, patch({ active: false }, 2))).statusCode, 200)
    assert.deepEqual(
      (await entries(kind + '?active=false')).data.map((x) => x.id),
      [row.id],
    )
    const restored = await anna.send(item, patch({ active: true }, 3))
    assert.equal(restored.json().id, row.id)
    assert.equal(restored.json().active, true)
  }
})
test('B3-06 B1-03: historical priorities remain readable, counts exclude inaccessible issues and projects', async (t) => {
  const { anna, entries } = await setup(t)
  const priority = (await anna.send('/catalogs/priorities', post(input))).json<CatalogEntry>()
  const task = await anna.send(project + '/issues', post({ ...create, priority_id: priority.id }))
  assert.equal(task.statusCode, 201, task.body)
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Только руководители', members: [{ user_id: smoke.anna }] }),
    )
  ).json()
  assert.ok(level.id)
  const other = await anna.send(
    project + '/issues',
    post({ ...create, priority_id: priority.id, security_level_id: level.id }),
  )
  assert.equal(other.statusCode, 201, other.body)
  const usage = async () => (await entries('priorities')).data.find((v) => v.id === priority.id)!.usage
  assert.deepEqual(await usage(), { issues: 2, projects: 1 })
  const revoke = await anna.send(
    '/security-levels/' + level.id,
    patch({ members: [{ user_id: smoke.ivan }] }),
  )
  assert.equal(revoke.statusCode, 200, revoke.body)
  assert.deepEqual(await usage(), { issues: 1, projects: 1 })
  const result = await anna.send('/catalogs/priorities/' + priority.id, patch({ active: false }))
  assert.equal(result.statusCode, 200)
  assert.equal((await anna.send('/issues/' + task.json().id)).json().priority.id, priority.id)
  assert.equal(
    (await anna.send(project + '/issues', post({ ...create, priority_id: priority.id }))).statusCode,
    422,
  )
  const types = await entries('types?project_id=' + smokeProjects.north)
  assert.equal(types.data.find((x) => x.id === task.json().type_id)?.usage.issues, 1)
})
test('B3-06 B3-04: reject structural edits to live workflows, invalid category, parent levels, and removal of every resolution', async (t) => {
  const { anna, entries } = await setup(t)
  const projectData = (await anna.send(project)).json()
  const status = projectData.statuses[0].id
  const statuses = '/catalogs/statuses'
  assert.equal((await anna.send('/catalogs/missing')).statusCode, 404)
  assert.equal((await anna.send('/catalogs/types/' + randomUUID(), patch({ active: false }))).statusCode, 404)
  assert.equal(
    (await anna.send('/catalogs/types', post({ ...input, level: 0, parent_levels: [0] }))).statusCode,
    422,
  )
  assert.equal((await anna.send(statuses, post(input))).statusCode, 422)
  assert.equal(
    (await anna.send(statuses, post({ ...input, code: 'OPEN', category: 'DONE' }))).statusCode,
    409,
  )
  assert.equal((await anna.send('/catalogs/resolutions', post({ ...input, level: 1 }))).statusCode, 422)
  assert.equal((await anna.send(statuses + '/' + status, patch({ category: 'DONE' }))).statusCode, 409)
  assert.equal((await anna.send(statuses + '/' + status, patch({ active: false }))).statusCode, 409)
  assert.equal(
    (await anna.send('/catalogs/types/' + smokeProjects.bug, patch({ active: false }))).statusCode,
    409,
  )
  const normal = (await entries('priorities')).data.find((v) => v.code === 'NORMAL')!
  assert.equal(
    (await anna.send('/catalogs/priorities/' + normal.id, patch({ active: false }))).statusCode,
    409,
  )
  const resolutions = (await entries('resolutions')).data
  for (const [index, r] of resolutions.entries()) {
    const res = await anna.send('/catalogs/resolutions/' + r.id, patch({ active: false }))
    assert.equal(res.statusCode, index === resolutions.length - 1 ? 409 : 200)
  }
})
