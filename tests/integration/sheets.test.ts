import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import { sheetHandler } from '../../apps/worker/src/sheets.js'
import { runJobBatch } from '../../apps/worker/src/jobs.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { SheetRequest } from '../../packages/domain/src/sheets.js'
import { post, patch } from '../fixtures/sprints.js'

async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const root = '/projects/' + p.north
  const policy = (await anna.send(root + '/permission-scheme')).json()
  const change = await anna.send(root + '/permission-scheme', {
    method: 'PUT',
    version: policy.version,
    body: {
      bindings: policy.bindings,
      grants: [
        ...policy.grants,
        { effect: 'ALLOW', action: 'data.export', subject: { user_id: smoke.anna } },
      ],
    },
  })
  assert.equal(change.statusCode, 200, change.body)
  const token = randomUUID()
  const conn = await anna.send(
    '/connections',
    post({
      provider: 'SHEETS',
      name: 'Таблицы отдела',
      scopes: ['write'],
      external_account: 'Отдел',
      access_token: token,
      project_ids: [p.north],
    }),
  )
  assert.equal(conn.statusCode, 201, conn.body)
  const connection_id = conn.json().id
  const issue = await anna.send(root + '/issues', post({ type_id: p.bug, summary: '=A1 + 2' }))
  assert.equal(issue.statusCode, 201, issue.body)
  const job = await anna.send(
    '/exports',
    post({ format: 'JSON', jql: 'project=SHOP', columns: ['key', 'summary'] }),
  )
  assert.equal(job.statusCode, 202, job.body)
  await runJobBatch(f.db, { tenantId: smoke.north })
  const url = '/exports/' + job.json().job_id + '/sheets/preview'
  const target = { connection_id, spreadsheet_id: 'sheet-a1', sheet: 'Активные', start_cell: 'Z8' }
  const preview = async () => {
    const result = await anna.send(url, post(target))
    assert.equal(result.statusCode, 200, result.body)
    const data = result.json()
    assert.equal(data.account, 'Отдел')
    assert.deepEqual(data.sample, [
      ['key', 'summary'],
      [issue.json().key, '=A1 + 2'],
    ])
    assert.equal(data.range, "'Активные'!Z8:AA9")
    assert.equal(result.body.includes(token), false)
    return '/sheet-previews/' + data.id
  }
  const sent: SheetRequest[] = []
  const run = (status = 200) =>
    drainOnce(f.db, {
      tenantId: smoke.north,
      maxPerTenant: 100,
      handlers: {
        'sheet-write': sheetHandler(f.db, f.config, async (data) => {
          sent.push(data)
          return status
        }),
      },
    })
  return { ...f, anna, ivan, issue: issue.json(), preview, token, connection_id, sent, run, url, target }
}

test('W5-04 X2-04: Sheets requires explicit confirmation, protects the exact range and cannot duplicate an accepted delivery', async (t) => {
  const { anna, ivan, run, token, preview, sent, logs } = await setup(t)
  const path = await preview()
  assert.equal((await ivan.send(path)).statusCode, 404)
  assert.equal((await anna.send(path)).json().state, 'PREVIEW')
  const cmd = post({ confirm: true }, 1)
  await run()
  assert.equal(sent.length, 0)
  assert.equal((await anna.send(path + '/confirm', post({ confirm: false }, 1))).statusCode, 422)
  assert.equal((await anna.send(path + '/confirm', post({ confirm: true }, 2))).statusCode, 412)
  const accepted = await anna.send(path + '/confirm', cmd)
  assert.equal(accepted.statusCode, 202, accepted.body)
  assert.equal(accepted.json().state, 'QUEUED')
  assert.deepEqual((await anna.send(path + '/confirm', cmd)).json(), accepted.json())
  await Promise.all([run(), run()])
  assert.equal(sent.length, 1)
  assert.equal(sent[0]!.range, "'Активные'!Z8:AA9")
  assert.equal(sent[0]!.token, token)
  assert.equal((await anna.send(path)).json().state, 'SENT')
  await run()
  assert.equal(sent.length, 1)
  assert.equal(JSON.stringify(logs).includes(token), false)
})
test('W5-04 X2-01: no remote writes after an edit, expired preview, or disconnected authorization', async (t) => {
  const { anna, connection_id, preview, run, sent, db, issue } = await setup(t)
  const stale = await preview()
  const id = stale.split('/').at(-1)!
  await withTenant(db, smoke.north, (tx) =>
    tx
      .updateTable('sheet_previews')
      .set({ expires_at: new Date(0) })
      .where('id', '=', id)
      .execute(),
  )
  assert.equal((await anna.send(stale)).statusCode, 410)
  assert.equal((await anna.send(stale + '/confirm', post({ confirm: true }, 1))).statusCode, 410)
  const one = await preview()
  const two = await preview()
  assert.equal((await anna.send(one + '/confirm', post({ confirm: true }, 1))).statusCode, 202)
  assert.equal(
    (await anna.send('/issues/' + issue.id, patch({ summary: 'Обновление' }, issue.version))).statusCode,
    200,
  )
  assert.equal((await anna.send(two + '/confirm', post({ confirm: true }, 1))).statusCode, 409)
  await run()
  assert.equal((await anna.send(one)).json().state, 'CANCELLED')
  assert.equal(
    (await anna.send('/connections/' + connection_id, { method: 'DELETE', version: 1 })).statusCode,
    204,
  )
  await run()
  assert.equal(sent.length, 0)
})

test('W5-04 X2-04: disconnect between confirmation and dispatch cancels the queued write before contacting Google', async (t) => {
  const { anna, connection_id, preview, run, sent } = await setup(t)
  const path = await preview()
  assert.equal((await anna.send(path + '/confirm', post({ confirm: true }, 1))).statusCode, 202)
  assert.equal(
    (await anna.send('/connections/' + connection_id, { method: 'DELETE', version: 1 })).statusCode,
    204,
  )
  await run()
  assert.equal(sent.length, 0)
  assert.equal((await anna.send(path)).json().state, 'CANCELLED')
})
