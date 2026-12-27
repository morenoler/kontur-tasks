import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { sql } from 'kysely'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import { apiFixture, smoke } from '../fixtures/api.js'

const project = '/projects/' + smokeProjects.north
const post = (body: unknown) => ({ method: 'POST' as const, body })
const rank = (issue_id: string, before_issue_id?: string, version = 1, in_backlog = false) => ({
  method: 'PUT' as const,
  body: { issue_id, before_issue_id, in_backlog },
  version,
  key: randomUUID(),
})
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test'),
    elena = await f.login('elena@north.test')
  const detail = (await anna.send(project)).json<ProjectDetail>()
  const url = '/boards/' + detail.board_id
  async function create(summary: string) {
    const r = await anna.send(project + '/issues', post({ type_id: smokeProjects.bug, summary }))
    assert.equal(r.statusCode, 201, r.body)
    return r.json<IssueDetail>()
  }
  const a = await create('Первая'),
    b = await create('Вторая'),
    c = await create('Третья')
  const positions = () =>
    withTenant(
      f.db,
      smoke.north,
      async (tx) =>
        (
          await sql<{
            id: string
            rank: string
          }>`select issue_id as id, rank_value as rank from public.board_ranks where board_id=${detail.board_id}::uuid order by rank_value`.execute(
            tx,
          )
        ).rows,
    )
  return { ...f, anna, ivan, elena, a, b, c, create, detail, url, move: url + '/rank', positions }
}
test('P1-04 P1-06 AC-P1-03: materialize by key, place between positions, encrypt cursors and preserve priority, status and issue version', async (t) => {
  const { ivan, anna, elena, url, a, b, c, move, positions, create } = await setup(t)
  const cmd = rank(c.id, b.id)
  const start = (await ivan.send(url + '?limit=1')).json()
  assert.equal((await elena.send(move, cmd)).statusCode, 403)
  const r = await ivan.send(move, cmd)
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.headers.etag, '"2"')
  assert.equal(r.json().version, 2)
  assert.deepEqual((await ivan.send(move, cmd)).json(), r.json())
  assert.deepEqual(await positions(), [
    { id: a.id, rank: '1024' },
    { id: c.id, rank: '1536' },
    { id: b.id, rank: '2048' },
  ])
  const d = await create('Следующая')
  const next = await ivan.send(url)
  assert.deepEqual(
    next.json().columns[0].data.map((row: { id: string }) => row.id),
    [a.id, c.id, b.id, d.id],
  )
  assert.ok(!/"(rank_value|rank|ordering)"\s*:/.test(next.body))
  const current = (await anna.send('/issues/' + c.id)).json<IssueDetail>()
  assert.equal(current.version, c.version)
  assert.equal(current.priority_id, c.priority_id)
  assert.equal(current.status_id, c.status_id)
  const page = (col: { id: string; next_cursor: string }) =>
    url + '?column_id=' + col.id + '&limit=1&cursor=' + col.next_cursor
  assert.equal((await ivan.send(page(start.columns[0]))).json().code, 'CURSOR_INVALID')
  let column = (await ivan.send(url + '?limit=1')).json().columns[0]
  const ids: string[] = []
  while (column) {
    ids.push(column.data[0].id)
    if (!column.has_more) break
    column = (await ivan.send(page(column))).json().columns[0]
  }
  assert.deepEqual(ids, [a.id, c.id, b.id, d.id])
  const pair = await Promise.all([anna.send(move, rank(b.id, a.id, 2)), ivan.send(move, rank(b.id, a.id, 2))])
  assert.deepEqual(pair.map((r) => r.statusCode).sort(), [200, 412])
  assert.deepEqual(
    (await positions()).map((r) => r.id),
    [b.id, a.id, c.id, d.id],
  )
  assert.equal((await ivan.send(move, rank(c.id, undefined, 3))).statusCode, 200)
  assert.deepEqual(
    (await positions()).map((r) => r.id),
    [b.id, a.id, d.id, c.id],
  )
})
test('P1-04 B1-05: hidden anchors stay secret and reserved during renumbering, unknown and unrelated issues do not mutate order', async (t) => {
  const { anna, ivan, a, b, c, url, move, positions, db } = await setup(t)
  const cmd = rank(c.id, b.id)
  assert.equal((await ivan.send(move, cmd)).statusCode, 200)
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Совет', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const hidden = await anna.send('/issues/' + c.id, {
    method: 'PATCH',
    body: { security_level_id: level.id },
    version: c.version,
  })
  assert.equal(hidden.statusCode, 200, hidden.body)
  assert.equal((await ivan.send(move, cmd)).statusCode, 404)
  assert.equal((await ivan.send(move, rank(a.id, c.id, 2))).statusCode, 404)
  assert.equal((await ivan.send(move, rank(a.id, randomUUID(), 2))).statusCode, 404)
  assert.equal((await ivan.send(move, rank(a.id, a.id, 2))).statusCode, 422)
  assert.equal((await ivan.send(move, rank(a.id, b.id, 2, true))).statusCode, 422)
  const other = (
    await anna.send(
      '/projects',
      post({ key: 'ELSE', name: 'Другой', kind: 'SOFTWARE', template: 'STANDARD' }),
    )
  ).json<ProjectDetail>()
  const otherType = (await anna.send('/projects/' + other.id))
    .json<ProjectDetail>()
    .types.find((x) => x.level === 0)!
  const peer = (
    await anna.send(
      '/projects/' + other.id + '/issues',
      post({ type_id: otherType.id, summary: 'Вне доски' }),
    )
  ).json()
  assert.equal((await anna.send(move, rank(a.id, peer.id, 2))).statusCode, 409)
  await withTenant(db, smoke.north, (tx) =>
    sql`update public.board_ranks set rank_value=case issue_id when ${a.id}::uuid then 1 when ${c.id}::uuid then 2 else 3 end`.execute(
      tx,
    ),
  )
  const changed = await ivan.send(move, rank(a.id, b.id, 2))
  assert.equal(changed.statusCode, 200, changed.body)
  assert.ok(!changed.body.includes(c.id))
  const view = await ivan.send(url)
  assert.ok(!view.body.includes(c.id))
  assert.equal(view.json().columns[0].count, 2)
  assert.deepEqual(
    (await positions()).map((x) => x.id),
    [c.id, a.id, b.id],
  )
  const first = await ivan.send(move, rank(b.id, a.id, 3))
  assert.equal(first.statusCode, 200, first.body)
  assert.deepEqual(
    (await positions()).map((x) => x.id),
    [c.id, b.id, a.id],
  )
})
