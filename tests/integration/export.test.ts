import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { apiFixture, smoke } from '../fixtures/api.js'
import { withTenant } from '../../packages/db/src/index.js'
import { runJobBatch } from '../../apps/worker/src/jobs.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import type { Job } from '../../packages/contracts/src/jobs.js'
const post = (body: unknown) => ({ method: 'POST' as const, body, key: randomUUID() })
const spec = {
  format: 'CSV',
  jql: 'project = FOO ORDER BY issue ASC',
  columns: ['key', 'summary', 'status', 'assignee', 'due'],
  delimiter: ';',
}
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test')
  const project = (
    await anna.send(
      '/projects',
      post({ name: 'Документы', key: 'FOO', kind: 'BUSINESS', template: 'STANDARD' }),
    )
  ).json<ProjectDetail>()
  const path = '/projects/' + project.id
  const policy = async (on: boolean, version = 1) => {
    const grants = on ? [{ subject: { user_id: smoke.ivan }, action: 'data.export', effect: 'ALLOW' }] : []
    const result = await anna.send(path + '/permission-scheme', {
      method: 'PUT',
      version,
      body: { bindings: [{ role: 'member', subject: { user_id: smoke.ivan } }], grants },
    })
    assert.equal(result.statusCode, 200, result.body)
  }
  const add = async (summary: string, level?: string) => {
    const issue = await anna.send(
      path + '/issues',
      post({ type_id: project.types[0]!.id, summary, security_level_id: level }),
    )
    assert.equal(issue.statusCode, 201, issue.body)
    return issue.json()
  }
  const queue = async (body: unknown = spec) => {
    const cmd = post(body)
    const response = await ivan.send('/exports', cmd)
    assert.equal(response.statusCode, 202, response.body)
    const id = response.json().job_id
    assert.equal((await ivan.send('/exports', cmd)).json().job_id, id)
    return '/jobs/' + id
  }
  const run = () => runJobBatch(f.db, { tenantId: smoke.north })
  const complete = async () => {
    const url = await queue()
    assert.equal((await ivan.send(url + '/result')).statusCode, 409)
    await run()
    const done = (await ivan.send(url)).json<Job>()
    assert.equal(done.state, 'SUCCEEDED')
    assert.ok(done.result_url?.endsWith(url + '/result'))
    assert.ok(Date.parse(done.result_expires_at!) <= Date.now() + 900000)
    return { url, id: done.id, result: url + '/result' }
  }
  return { ...f, anna, ivan, policy, path, queue, add, run, complete }
}
test('A3-07 W5-03 B1-04: export selected columns only, escape CSV formulas and separators, recheck session and grant on every download', async (t) => {
  const { anna, ivan, policy, path, add, complete } = await setup(t)
  await policy(false)
  await add('=1+2;"План"')
  await add('Встреча с командой')
  const level = await anna.send(
    path + '/security-levels',
    post({ name: 'Личное', members: [{ user_id: smoke.anna }] }),
  )
  await add('Закрытая строка', level.json().id)
  assert.equal((await ivan.send('/exports', post(spec))).statusCode, 403)
  await policy(true, 2)
  for (const invalid of [
    { format: 'PDF' },
    { columns: ['key', 'key'] },
    { columns: [] },
    { columns: ['security_level_id'] },
    { delimiter: '\n' },
    { jql: 'foo !!' },
  ])
    assert.equal((await ivan.send('/exports', post({ ...spec, ...invalid }))).statusCode, 422)
  const { url, result } = await complete()
  assert.equal((await anna.send(result)).statusCode, 404)
  const csv = await ivan.send(result)
  assert.equal(csv.statusCode, 200, csv.body)
  assert.match(csv.headers['content-type'] as string, /text\/csv/)
  assert.match(csv.headers['content-disposition'] as string, /attachment/)
  assert.match(csv.headers['cache-control'] as string, /no-store/)
  const lines = csv.body.trim().split('\r\n')
  assert.equal(lines.length, 3)
  assert.equal(lines[0], '"key";"summary";"status";"assignee";"due"')
  assert.ok(lines[1]?.includes(`"'=1+2;""План"""`), csv.body)
  assert.ok(lines[2]?.includes('Встреча с командой'))
  assert.ok(!csv.body.includes('Закрытая строка'))
  assert.equal((await ivan.send(result)).body, csv.body)
  await policy(false, 3)
  assert.equal((await ivan.send(url)).json().result_url, null)
  assert.equal((await ivan.send(result)).statusCode, 403)
})
test('A3-07 W5-03: expired snapshots and changed issue visibility block old links, cancelled exports have no result', async (t) => {
  const { db, anna, ivan, policy, add, complete, queue, path, run } = await setup(t)
  await policy(true)
  const issue = await add('Временная запись')
  const cancelled = await queue()
  await ivan.send(cancelled + '/cancel', { ...post({}), version: 1 })
  assert.equal(await run(), 0)
  assert.equal((await ivan.send(cancelled + '/result')).statusCode, 409)
  const { id, url, result } = await complete()
  await withTenant(db, smoke.north, (tx) =>
    tx
      .updateTable('jobs')
      .where('id', '=', id)
      .set({ result_expires_at: sql<Date>`now() - interval '1 minute'` })
      .execute(),
  )
  assert.equal((await ivan.send(result)).statusCode, 410)
  assert.equal((await ivan.send(url)).json().result_url, null)
  const level = await anna.send(
    path + '/security-levels',
    post({ name: 'Закрытый', members: [{ user_id: smoke.anna }] }),
  )
  const current = await complete()
  await anna.send('/issues/' + issue.id, {
    method: 'PATCH',
    version: 1,
    body: { security_level_id: level.json().id },
  })
  const blocked = await ivan.send(current.result)
  assert.ok([403, 409].includes(blocked.statusCode), blocked.body)
  assert.ok(!blocked.body.includes(issue.summary))
})

test('W5-04 X2-04: JSON, XML, DOCX and XLSX use typed selected values and reject cross-account or invalidated downloads', async (t) => {
  const { anna, ivan, policy, add, queue, run } = await setup(t)
  await policy(true)
  const issue = await add('=1+1 & <JSON>')
  const saved: string[] = []
  for (const format of ['JSON', 'XML', 'XLSX', 'DOCX']) {
    const job = await queue({ ...spec, columns: ['key', 'summary', 'updated', 'points'], format })
    await run()
    const { result_url, format: name } = (await ivan.send(job)).json<Job>()
    assert.equal(name, format)
    assert.ok(result_url)
    saved.push(result_url)
    assert.equal((await anna.send(result_url)).statusCode, 404)
    assert.equal((await ivan.send(job + '/result')).statusCode, 404)
    const result = await ivan.send(result_url)
    assert.equal(result.statusCode, 200)
    assert.ok(String(result.headers['content-disposition']).endsWith('.' + format.toLowerCase() + '"'))
    assert.match(String(result.headers['cache-control']), /no-store/)
    if (format === 'JSON') {
      const [row] = result.json()
      assert.deepEqual(Object.keys(row), ['key', 'summary', 'updated', 'points'])
      assert.equal(row.key, issue.key)
      assert.equal(row.summary, issue.summary)
      assert.match(row.updated, /T\d\d:\d\d:\d\d[+-]\d\d:\d\d$/)
    } else if (format === 'XML') assert.match(result.body, /&amp; &lt;JSON&gt;/)
    else assert.equal(result.rawPayload.subarray(0, 2).toString(), 'PK')
  }
  await policy(false, 2)
  for (const url of saved) assert.equal((await ivan.send(url)).statusCode, 403)
})
