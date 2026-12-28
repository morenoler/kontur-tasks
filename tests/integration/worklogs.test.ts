import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'

const start = '2026-10-07T17:15:00+03:00'
const post = (seconds: number, version = 1, extra = {}) => ({
  method: 'POST' as const,
  key: randomUUID(),
  version,
  body: { started_at: start, seconds, note: 'Проверил заявку', remaining_mode: 'AUTO', ...extra },
})
const edit = (seconds: number, version = 1, extra = {}) => ({
  method: 'PATCH' as const,
  key: randomUUID(),
  version,
  body: { seconds, remaining_mode: 'AUTO', ...extra },
})
const remove = (version = 1) => ({ method: 'DELETE' as const, key: randomUUID(), version })
const item = (id: string) => '/worklogs/' + id
async function setup(t: TestContext, remaining: number | null = 28800) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test'),
    elena = await f.login('elena@north.test')
  const response = await anna.send('/projects/' + smokeProjects.north + '/issues', {
    method: 'POST',
    body: {
      type_id: smokeProjects.bug,
      summary: 'Сверка счетов',
      points: 5,
      original_seconds: 36000,
      remaining_seconds: remaining,
    },
  })
  assert.equal(response.statusCode, 201, response.body)
  const issue = '/issues/' + response.json().id
  const path = issue + '/worklogs'
  const totals = async (spent_seconds: number, remaining_seconds: number | null, version: number) => {
    const data = (await ivan.send(issue)).json()
    assert.deepEqual(
      [data.spent_seconds, data.remaining_seconds, data.version, data.original_seconds, data.points],
      [spent_seconds, remaining_seconds, version, 36000, 5],
    )
  }
  return { ...f, anna, ivan, elena, path, issue, totals }
}

test('W2-05 AC-W2-02 A3-03 A3-04 W2-02: AUTO uses the duration delta and KEEP preserves the remaining estimate on delete', async (t) => {
  const { ivan, anna, issue, path, totals, db } = await setup(t)
  const create = post(10800)
  const res = await ivan.send(path, create)
  assert.equal(res.statusCode, 201, res.body)
  const { id, version, started_at, author, spent_seconds, remaining_seconds } = res.json()
  assert.equal(res.headers.etag, '"1"')
  assert.ok(res.headers.location?.endsWith(item(id)))
  assert.deepEqual(
    [started_at, author.id, spent_seconds, remaining_seconds, version],
    ['2026-10-07T14:15:00.000Z', smoke.ivan, 10800, 18000, 1],
  )
  assert.deepEqual((await ivan.send(path, create)).json(), res.json())
  await totals(10800, 18000, 2)
  const updated = await ivan.send(item(id), edit(7200))
  assert.equal(updated.statusCode, 200, updated.body)
  assert.equal(updated.json().note, 'Проверил заявку')
  assert.equal(updated.json().version, 2)
  await totals(7200, 21600, 3)
  const drop = remove(2)
  const deleted = await ivan.send(item(id) + '?remaining_mode=KEEP', drop)
  assert.equal(deleted.statusCode, 200, deleted.body)
  assert.deepEqual([deleted.json().spent_seconds, deleted.json().remaining_seconds], [0, 21600])
  assert.deepEqual((await ivan.send(item(id) + '?remaining_mode=KEEP', drop)).json(), deleted.json())
  assert.equal((await ivan.send(item(id) + '?remaining_mode=AUTO', drop)).json().code, 'KEY_REUSED')
  assert.equal((await ivan.send(item(id), edit(10, 3))).statusCode, 404)
  assert.deepEqual((await anna.send(path)).json().data, [])
  await totals(0, 21600, 4)
  const changes = (await anna.send(issue + '/history'))
    .json()
    .data.filter((h: { action: string }) => h.action === 'issue.worklogged')
  assert.equal(changes.length, 3)
  assert.ok(
    changes.some((h: { changes: { spent_seconds: { to: number } } }) => h.changes.spent_seconds.to === 7200),
  )
  assert.equal(JSON.stringify(changes).includes('Проверил заявку'), false)
  await withTenant(db, smoke.north, async (tx) => {
    const events = await tx
      .selectFrom('outbox_events')
      .selectAll()
      .where('event_type', '=', 'issue.worklogged')
      .execute()
    assert.equal(events.length, 3)
    assert.equal(JSON.stringify(events).includes('Проверил заявку'), false)
  })
})

test('W2-05 B1-04: own, other and read-only grants are distinct, enforce match and validate modes', async (t) => {
  const { ivan, anna, elena, path, totals } = await setup(t, null)
  assert.equal((await elena.send(path, post(10))).statusCode, 403)
  assert.equal((await ivan.send(path, { ...post(100), version: undefined })).statusCode, 428)
  for (const req of [
    post(0),
    post(-1),
    post(2.2),
    post(10, 1, { started_at: '2026-10-07' }),
    post(1, 1, { remaining_mode: 'SET' }),
    post(2, 1, { remaining_seconds: 2 }),
    post(10, 1, { author_id: smoke.anna }),
  ]) {
    assert.equal((await ivan.send(path, req)).statusCode, 422)
  }
  const log = await anna.send(path, post(500))
  assert.equal(log.statusCode, 201, log.body)
  const url = item(log.json().id)
  await totals(500, null, 2)
  assert.equal((await ivan.send(url, edit(300))).statusCode, 403)
  assert.equal((await ivan.send(url + '?remaining_mode=KEEP', remove())).statusCode, 403)
  assert.equal((await elena.send(path)).json().data[0].can_edit, false)
  assert.equal((await anna.send(url, edit(300, 2))).statusCode, 412)
  assert.equal((await ivan.send(path, post(1))).statusCode, 412)
  const next = await ivan.send(path, post(120, 2, { remaining_mode: 'SET', remaining_seconds: 60 }))
  assert.equal(next.statusCode, 201, next.body)
  await totals(620, 60, 3)
  const other = item(next.json().id)
  assert.equal((await anna.send(other, edit(300, 1, { note: null }))).statusCode, 200)
  await totals(800, 0, 4)
  for (const query of [
    '',
    '?remaining_mode=SET',
    '?remaining_mode=SET&remaining_seconds=-1',
    '?remaining_mode=AUTO&remaining_seconds=1',
  ]) {
    assert.equal((await ivan.send(other + query, remove(2))).statusCode, 422)
  }
  assert.equal((await anna.send(other + '?remaining_mode=AUTO', remove(2))).statusCode, 200)
  await totals(500, 300, 5)
  assert.equal((await anna.send(url + '?remaining_mode=SET&remaining_seconds=321', remove())).statusCode, 200)
  await totals(0, 321, 6)
})
test('W2-05 A3-02 A3-04: concurrent corrections serialize on the issue and separate edits retain every delta', async (t) => {
  const { ivan, path, totals } = await setup(t)
  const first = post(300)
  const [a, b] = await Promise.all([ivan.send(path, first), ivan.send(path, first)])
  assert.equal(a.statusCode, 201, a.body)
  assert.deepEqual(a.json(), b.json())
  const c = await ivan.send(path, post(600, 2))
  assert.equal(c.statusCode, 201, c.body)
  const u = item(a.json().id),
    v = item(c.json().id)
  const changes = await Promise.all([ivan.send(u, edit(150)), ivan.send(v, edit(1000))])
  assert.deepEqual(
    changes.map((r) => r.statusCode),
    [200, 200],
  )
  await totals(1150, 27650, 5)
  const list = await ivan.send(path + '?limit=1')
  assert.equal(list.json().has_more, true)
  const next = (
    await ivan.send(path + '?limit=1&cursor=' + encodeURIComponent(list.json().next_cursor))
  ).json()
  assert.equal(next.has_more, false)
  assert.notEqual(list.json().data[0].id, next.data[0].id)
  const corrections = await Promise.all([ivan.send(u, edit(100, 2)), ivan.send(u, edit(200, 2))])
  assert.deepEqual(corrections.map((r) => r.statusCode).sort(), [200, 412])
  const final = corrections.find((r) => r.statusCode === 200)!.json()
  const spent = 1000 + final.seconds
  await totals(spent, 28800 - spent, 6)
})
