import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke, type Browser } from '../fixtures/api.js'
import { seedIssues } from '../../packages/db/src/seed-issues.js'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { Page } from '../../packages/contracts/src/client.js'
import type {
  Issue,
  IssueDetail,
  Transition,
  Status,
  HistoryEntry,
  ProjectDetail,
} from '../../packages/contracts/src/types.js'

type Column = Page<Issue> & { id: string; name: string; statuses: Status[]; count: number }
type Board = { id: string; name: string; version: number; columns: Column[] }
const project = '/projects/' + p.north,
  issues = project + '/issues'
const data = {
  type_id: p.bug,
  summary: 'Чек приходит дважды',
  assignee_id: smoke.ivan,
  due_date: '2027-01-15',
}
const create = { method: 'POST' as const, key: 'smoke-create-0001', body: data }
const query = {
  jql: 'project = SHOP AND statusCategory != Done ORDER BY due ASC',
  fields: ['key', 'summary', 'due', 'assignee'],
  limit: 50,
}
async function fixture(t: TestContext) {
  const f = await apiFixture(t)
  await seedIssues(f.db, f.config)
  const anna = await f.login()
  const shop = (await anna.send(project)).json<ProjectDetail>()
  const boardPath = '/boards/' + shop.board_id
  const ivan = await f.login('ivan@north.test')
  const result = await anna.send(issues, create)
  assert.equal(result.statusCode, 201, result.body)
  assert.equal(result.headers.etag, '"1"')
  const issue = result.json<IssueDetail>()
  const url = '/issues/' + issue.id
  return { ...f, anna, ivan, issue, url, boardPath, transitions: url + '/transitions' }
}
const search = (user: Browser, body: unknown) => user.send('/search', { method: 'POST', noKey: true, body })
async function cards(user: Browser, path: string) {
  const res = await user.send(path)
  assert.equal(res.statusCode, 200, res.body)
  return res.json<Board>()
}
async function advance(user: Browser, path: string, version: number, to: string) {
  const forms = (await user.send(path)).json<Page<Transition>>()
  const choice = forms.data.find((tr) => tr.to_status.code === to)!
  assert.ok(choice)
  const res = await user.send(path, {
    method: 'POST',
    version,
    body: { transition_id: choice.id, fields: to === 'DONE' ? { resolution_id: p.fixed } : {} },
  })
  assert.equal(res.statusCode, 200, res.body)
  const issue = res.json<IssueDetail>()
  assert.equal(issue.status.code, to)
  assert.equal(issue.version, version + 1)
  return issue
}
test('Q2-01 Q2-02 Q2-03 AC-Q2-01 Q2-04 P1-01 P1-02 P1-06: North and South SHOP-42, board and search agree at each version', async (t) => {
  const { anna, ivan, login, issue, url, boardPath, transitions, db } = await fixture(t)
  assert.equal(issue.key, 'SHOP-42')
  assert.equal(issue.summary, data.summary)
  assert.equal(issue.version, 1)
  assert.equal(issue.status.code, 'TODO')
  assert.equal(issue.status.category, 'TODO')
  assert.equal(issue.resolution_id, null)
  const elena = await login('elena@north.test')
  const pavel = await login('pavel@south.test')
  pavel.tenant = smoke.south
  assert.equal(
    (await elena.send(url, { method: 'PATCH', version: 1, body: { assignee_id: smoke.anna } })).statusCode,
    403,
  )
  assert.equal((await pavel.send(url)).statusCode, 404)
  assert.equal((await pavel.send(boardPath)).statusCode, 404)
  const other = (await pavel.send('/issues/by-key/SHOP-42')).json<IssueDetail>()
  assert.equal(other.key, issue.key)
  assert.notEqual(other.id, issue.id)
  assert.notEqual(other.summary, issue.summary)
  const board = await cards(elena, boardPath)
  assert.deepEqual(
    board.columns.map((c) => c.name),
    ['К выполнению', 'В работе', 'Готово'],
  )
  assert.deepEqual(
    board.columns.map((c) => c.statuses.map((s) => s.code)),
    [['TODO'], ['DOING', 'REVIEW'], ['DONE']],
  )
  for (const [v, code] of [
    [1, 'DOING'],
    [2, 'REVIEW'],
  ] as const) {
    const current = await advance(ivan, transitions, v, code)
    const working = await cards(anna, boardPath)
    assert.deepEqual(
      working.columns.map((c) => c.count),
      [0, 1, 0],
    )
    assert.equal(working.columns[1]!.data[0]!.version, current.version)
    assert.equal(working.columns[1]!.data[0]!.status.code, code)
  }
  const close = {
    method: 'POST' as const,
    version: 3,
    key: 'smoke-close-0001',
    body: { transition_id: p.close, fields: { resolution_id: p.fixed } },
  }
  const first = await ivan.send(transitions, close)
  assert.equal(first.statusCode, 200)
  assert.equal(first.headers.etag, '"4"')
  assert.equal(first.json().status.category, 'DONE')
  assert.ok(first.json().resolved_at)
  assert.equal(first.json().resolution_id, p.fixed)
  assert.deepEqual((await ivan.send(transitions, close)).json(), first.json())
  assert.equal((await ivan.send(transitions, { ...close, key: randomUUID() })).statusCode, 412)
  const done = await cards(elena, boardPath)
  assert.deepEqual(
    done.columns.map((c) => c.count),
    [0, 0, 1],
  )
  assert.equal(done.columns.flatMap((c) => c.data).length, 1)
  assert.equal(done.columns[2]!.data[0]?.id, issue.id)
  const history = (await anna.send(url + '/history')).json<Page<HistoryEntry>>()
  assert.equal(history.data.filter((i) => i.action === 'issue.transitioned').length, 3)
  assert.deepEqual((await search(anna, query)).json().data, [])
  const reopened = await advance(ivan, transitions, 4, 'TODO')
  assert.equal(reopened.resolution_id, null)
  assert.equal(reopened.resolved_at, null)
  const result = await search(anna, query)
  assert.equal(result.statusCode, 200, result.body)
  assert.deepEqual(result.json().data, [
    {
      id: issue.id,
      version: 5,
      key: 'SHOP-42',
      summary: data.summary,
      due: data.due_date,
      assignee: { id: smoke.ivan, name: 'Иван' },
    },
  ])
  assert.equal((await cards(ivan, boardPath)).columns[0]?.data[0]?.version, 5)
  assert.equal((await elena.send(url)).json().version, 5)
  await withTenant(db, smoke.north, async (tx) => {
    const events = await tx
      .selectFrom('outbox_events')
      .selectAll()
      .where('aggregate_id', '=', issue.id)
      .orderBy('aggregate_version')
      .execute()
    assert.equal(events.length, 5)
    assert.deepEqual(events[3]?.payload, { from: 'REVIEW', to: 'DONE', resolution_id: p.fixed })
    assert.equal(
      (await tx.selectFrom('notifications').select('id').where('issue_id', '=', issue.id).execute()).length,
      1,
    )
  })
})

test('P1-01 P1-06 AC-W3-01: independent board cursors, filters before counts, inline assignment updates one card', async (t) => {
  const { anna, ivan, issue, boardPath, url, db } = await fixture(t)
  for (let i = 0; i < 4; i++) {
    const result = await anna.send(issues, { method: 'POST', body: { ...data, summary: 'Позиция ' + i } })
    assert.equal(result.statusCode, 201, result.body)
  }
  await withTenant(db, smoke.north, async (tx) => {
    await tx.updateTable('issues').set({ archived_at: new Date() }).where('key', '=', 'SHOP-43').execute()
    await tx.updateTable('issues').set({ deleted_at: new Date() }).where('key', '=', 'SHOP-44').execute()
  })
  const first = await cards(ivan, boardPath + '?limit=2')
  const column = first.columns[0]!
  assert.equal(column.count, 3)
  assert.equal(column.data.length, 2)
  assert.equal(column.has_more, true)
  const next = await cards(
    ivan,
    boardPath + '?limit=2&column_id=' + column.id + '&cursor=' + column.next_cursor,
  )
  assert.equal(next.columns.length, 1)
  assert.equal(next.columns[0]!.has_more, false)
  assert.deepEqual([...column.data, ...next.columns[0]!.data].map((i) => i.key).sort(), [
    'SHOP-42',
    'SHOP-45',
    'SHOP-46',
  ])
  const bad = await ivan.send(
    boardPath + '?limit=2&column_id=' + first.columns[1]!.id + '&cursor=' + column.next_cursor,
  )
  assert.equal(bad.statusCode, 409)
  const patch = await anna.send(url, { method: 'PATCH', version: 1, body: { assignee_id: smoke.anna } })
  assert.equal(patch.statusCode, 200)
  const rows = (await cards(ivan, boardPath)).columns.flatMap((c) => c.data).filter((i) => i.id === issue.id)
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.assignee_id, smoke.anna)
})

test('B3-02 P1-02 AC-P1-01: two close transitions require an explicit choice and resolution, reject without mutation', async (t) => {
  const { db, ivan, issue, boardPath, transitions, url } = await fixture(t)
  await advance(ivan, transitions, 1, 'DOING')
  await advance(ivan, transitions, 2, 'REVIEW')
  await withTenant(db, smoke.north, async (tx) => {
    const src = await tx
      .selectFrom('transitions')
      .select(['tenant_id', 'workflow_version_id', 'from_status_id', 'to_status_id', 'form'])
      .where('id', '=', p.close)
      .executeTakeFirstOrThrow()
    await tx
      .insertInto('transitions')
      .values({
        ...src,
        code: 'SECOND_CLOSE',
        name: 'Завершить повторно',
        name_en: 'Another close',
        position: 19,
      })
      .execute()
  })
  const forms = (await ivan.send(transitions))
    .json<Page<Transition>>()
    .data.filter((f) => f.to_status.category === 'DONE')
  assert.equal(forms.length, 2)
  assert.ok(forms.every((f) => f.fields.resolution_id?.required))
  for (const request of [
    { fields: { resolution_id: p.fixed } },
    { transition_id: forms[1]!.id, fields: {} },
  ]) {
    assert.equal(
      (await ivan.send(transitions, { method: 'POST', version: 3, body: request })).statusCode,
      422,
    )
    const current = await cards(ivan, boardPath)
    assert.equal(current.columns[1]!.data[0]?.status.code, 'REVIEW')
    assert.equal((await ivan.send(url)).json().version, 3)
  }
  const accepted = await ivan.send(transitions, {
    method: 'POST',
    version: 3,
    body: { transition_id: forms[1]!.id, fields: { resolution_id: p.fixed } },
  })
  assert.equal(accepted.statusCode, 200)
  assert.equal((await cards(ivan, boardPath)).columns[2]!.data[0]?.id, issue.id)
  assert.equal((await ivan.send(url + '/history')).json().data.length, 4)
})

test('W4-01 W4-02 W4-03 W4-05: private filters, syntax diagnostics, field projection, ownership, replay and re-evaluation', async (t) => {
  const { anna, ivan, issue } = await fixture(t)
  const invalid = await search(anna, { jql: 'project = SHOP AND (', fields: [] })
  assert.equal(invalid.statusCode, 422)
  assert.ok(invalid.json().errors[0].position > 0)
  const input = {
    name: 'Контроль чеков',
    jql: 'summary ~ "Чек" AND assignee = currentUser()',
    columns: query.fields,
  }
  const save = await ivan.send('/filters', { method: 'POST', body: input })
  assert.equal(save.statusCode, 201, save.body)
  const url = '/filters/' + save.json().id
  assert.equal((await anna.send(url)).statusCode, 404)
  assert.equal((await anna.send('/filters')).json().data.length, 0)
  const stored = (await ivan.send(url)).json()
  assert.deepEqual(stored.columns, input.columns)
  const found = await search(ivan, { jql: stored.jql, fields: stored.columns })
  assert.equal(found.json().data[0].id, issue.id)
  assert.equal((await search(anna, { jql: stored.jql, fields: stored.columns })).json().data.length, 0)
  assert.equal(
    (await ivan.send(url, { method: 'PATCH', version: 1, body: { name: 'Обновление' } })).statusCode,
    200,
  )
  assert.equal((await ivan.send(url, { method: 'DELETE', version: 1 })).statusCode, 412)
  const remove = { method: 'DELETE' as const, version: 2, key: randomUUID() }
  assert.equal((await ivan.send(url, remove)).statusCode, 204)
  assert.equal((await ivan.send(url, remove)).statusCode, 204)
  assert.equal((await ivan.send(url)).statusCode, 404)
})
