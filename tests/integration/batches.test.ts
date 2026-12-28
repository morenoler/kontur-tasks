import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import pg from 'pg'
import { sql } from 'kysely'
import { withTenant } from '../../packages/db/src/index.js'
import { batchFixture, selection, preview, path, run, edit, confirm } from '../fixtures/batches.js'
import { smoke } from '../fixtures/api.js'
import { post, patch, project } from '../fixtures/sprints.js'

const url = (row: { id: string }) => '/issues/' + row.id
test('W5-01 W5-02 AC-W5-01: reject 1001 unique ids, isolate stale versions, replay one confirmed plan without duplicate writes', async (t) => {
  const { anna, ivan, add, plan, tick, get } = await batchFixture(t)
  const a = await add('Таблица'),
    b = await add('Ссылки'),
    c = await add('Программа')
  const direct = selection(a, b, c)
  for (const pick of [
    selection(),
    selection(a, a),
    selection(...Array.from({ length: 1001 }, () => ({ id: randomUUID(), version: 1 }))),
  ])
    assert.equal((await anna.send(preview, post(edit(pick)))).statusCode, 422)
  const p = await plan(edit(direct))
  assert.equal(p.pending, 3)
  assert.equal(p.state, 'PREVIEW')
  assert.ok(Date.parse(p.expires_at) > Date.now() + 14 * 60000)
  assert.deepEqual(p.data[0]?.preview, {
    before: { flagged: false },
    after: { flagged: true },
    access_change: 'UNCHANGED',
    lost_fields: [],
  })
  assert.equal((await anna.send(url(a))).json().version, 1)
  assert.equal((await ivan.send(path(p))).statusCode, 404)
  assert.equal((await ivan.send(run(p), confirm())).statusCode, 404)
  assert.equal((await anna.send(run(p), post({ confirm: false }, 1))).statusCode, 422)
  assert.equal((await anna.send(run(p), confirm(3))).statusCode, 412)
  assert.equal((await ivan.send(url(b), patch({ summary: 'Правка коллеги' }))).statusCode, 200)
  const request = confirm()
  const result = await anna.send(run(p), request)
  assert.equal(result.statusCode, 202, result.body)
  const job = '/jobs/' + result.json().job_id
  assert.deepEqual((await anna.send(run(p), confirm())).json(), result.json())
  await tick()
  assert.equal((await get(p)).pending, 2)
  await Promise.all([tick(), tick()])
  await tick()
  const report = await get(p)
  assert.equal(report.state, 'FINISHED')
  assert.equal(report.succeeded, 2)
  assert.equal(report.failed, 1)
  assert.deepEqual(
    report.data.map((r) => [r.state, r.error_code]),
    [
      ['SUCCEEDED', null],
      ['FAILED', 'STALE_VERSION'],
      ['SUCCEEDED', null],
    ],
  )
  assert.ok(report.data.every((r) => !r.preview))
  const status = (await anna.send(job)).json()
  assert.equal(status.state, 'PARTIAL')
  assert.equal(status.progress, 100)
  assert.ok(status.result_url.endsWith(path(p)))
  assert.deepEqual((await anna.send(run(p), request)).json(), result.json())
  assert.equal(await tick(), 0)
  for (const row of [a, b, c]) {
    const item = (await anna.send(url(row))).json()
    assert.equal(item.version, 2)
    assert.equal(item.flagged, row.id !== b.id)
  }
})

test('W5-01 W5-02: materialized JQL, signed paging, case-insensitive list operations and independent security command', async (t) => {
  const { anna, ivan, add, plan, get, tick, execute } = await batchFixture(t)
  const a = await add('Заказ', null, { labels: ['Форма', 'Проверить'] })
  await add('Окно', null, { labels: ['Форма'] })
  const pick = { jql: 'project = SHOP AND labels = "Форма"' }
  const p = await plan(edit(pick, { labels: { mode: 'ADD', values: ['форма', 'Раздел'] } }))
  assert.equal(p.total, 2)
  const late = await add('Новая', null, { labels: ['Форма'] })
  const first = (await anna.send(path(p) + '?limit=1')).json()
  assert.ok(first.has_more)
  const last = (await anna.send(path(p) + '?limit=1&cursor=' + encodeURIComponent(first.next_cursor))).json()
  assert.equal(last.has_more, false)
  assert.notEqual(first.data[0].key, last.data[0].key)
  await execute(p)
  await tick()
  await tick()
  assert.equal((await get(p)).succeeded, 2)
  assert.deepEqual((await anna.send(url(late))).json().labels, ['Форма'])
  assert.deepEqual(
    new Set((await anna.send(url(a))).json().labels),
    new Set(['Форма', 'Проверить', 'Раздел']),
  )
  for (const [mode, value] of [
    ['REMOVE', 'Проверить'],
    ['REPLACE', 'Акт'],
  ] as const) {
    const row = (await anna.send(url(a))).json()
    const plan1 = await plan(edit(selection(row), { labels: { mode, values: [value] } }))
    await execute(plan1)
    await tick()
    assert.equal((await get(plan1)).succeeded, 1)
  }
  const row = (await anna.send(url(a))).json()
  assert.deepEqual(row.labels, ['Акт'])
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Финансы', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const parameters = { security_level_id: level.id }
  assert.equal((await anna.send(preview, post(edit(selection(row), parameters)))).statusCode, 422)
  const security = { operation: 'SECURITY', selection: selection(row), parameters }
  assert.equal((await plan(security, ivan)).failed, 1)
  const secured = await plan(security)
  assert.equal(secured.data[0]!.preview?.access_change, 'CHANGED')
  await execute(secured)
  await tick()
  assert.equal((await ivan.send(url(a))).statusCode, 404)
})

test('W5-02: archive and delete group all current subtasks, reject new dependencies and skip revoked permissions', async (t) => {
  const { anna, ivan, add, child, plan, get, tick, execute, grants } = await batchFixture(t)
  const parent = await add('Семья')
  const extra = { type_id: child, parent_id: parent.id }
  const sub = await add('Первая', null, extra)
  const request = { operation: 'ARCHIVE', selection: selection(sub, parent), parameters: {} }
  const denied = await plan(request, ivan)
  assert.equal(denied.failed, 1)
  assert.equal(denied.skipped, 1)
  const first = await plan(request)
  assert.equal(first.total, 2)
  assert.equal(new Set(first.data.map((r) => r.group_id)).size, 1)
  const another = await add('Вторая', null, extra)
  await execute(first)
  await tick()
  const stale = await get(first)
  assert.equal(stale.data[0]?.error_code, 'STALE_VERSION')
  assert.equal(stale.skipped, 1)
  assert.equal((await anna.send(url(parent))).json().archived_at, null)
  const ok = await plan(request)
  await execute(ok)
  await tick()
  assert.equal((await get(ok)).succeeded, 3)
  assert.ok((await anna.send(url(another))).json().archived_at)
  const remove = await add('В корзину')
  const deletion = await plan({ operation: 'DELETE', selection: selection(remove), parameters: {} })
  await execute(deletion)
  await tick()
  assert.equal((await get(deletion)).data[0]?.issue_id, null)
  assert.equal((await anna.send(url(remove))).statusCode, 404)
  const item = await add('Доступ')
  const r = await plan(edit(selection(item)), ivan)
  const job = await execute(r, ivan)
  await grants([smoke.anna], 2)
  await tick()
  assert.equal((await ivan.send(path(r))).statusCode, 403)
  assert.equal((await ivan.send(job)).json().state, 'FAILED')
  assert.equal((await anna.send(url(item))).json().version, 1)
})

test('W5-01 W5-02: transitions require a matching immutable workflow, never run on preview, respect expiry and cancellation', async (t) => {
  const { anna, add, plan, execute, db, tick, get } = await batchFixture(t)
  const a = await add('В работу'),
    b = await add('Подождать')
  const transitions = (await anna.send(url(a) + '/transitions')).json().data
  const row = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('issues').select('workflow_version_id').where('id', '=', a.id).executeTakeFirstOrThrow(),
  )
  const input = (workflow_version_id: string) => ({
    operation: 'TRANSITION',
    selection: selection(a, b),
    parameters: { transitions: [{ workflow_version_id, transition_id: transitions[0].id, fields: {} }] },
  })
  const options = await anna.send('/batches/options', post(selection(a, b)))
  assert.equal(options.statusCode, 200, options.body)
  assert.equal(options.json().groups[0].count, 2)
  assert.equal(options.json().groups[0].workflow_version_id, row.workflow_version_id)
  assert.equal(options.json().groups[0].transitions[0].id, transitions[0].id)
  const wrong = await plan(input(randomUUID()))
  assert.equal(wrong.failed, 2)
  assert.equal((await anna.send(run(wrong), confirm())).statusCode, 409)
  const expired = await plan(input(row.workflow_version_id))
  await withTenant(db, smoke.north, (tx) =>
    sql`update public.batch_plans set expires_at=clock_timestamp() where id=${expired.id}`.execute(tx),
  )
  assert.equal((await anna.send(run(expired), confirm())).statusCode, 410)
  await tick()
  assert.equal((await get(expired)).state, 'EXPIRED')
  const p = await plan(input(row.workflow_version_id))
  assert.equal(p.pending, 2)
  assert.equal(p.data[0]?.preview?.after.status_id, transitions[0].to_status.id)
  assert.equal((await anna.send(url(a))).json().version, 1)
  const job = await execute(p)
  await tick()
  assert.equal((await anna.send(job + '/cancel', post({}, 2))).statusCode, 200)
  assert.equal(await tick(), 0)
  const end = await get(p)
  assert.equal(end.state, 'CANCELLED')
  assert.equal(end.succeeded, 1)
  assert.equal(end.skipped, 1)
  assert.equal((await anna.send(url(a))).json().version, 2)
  assert.equal((await anna.send(url(b))).json().version, 1)
})

test('W5-01 AC-W5-01: JQL admits exactly one thousand rows and rejects the next one before saving another plan', async (t) => {
  const { anna, db, add, plan, execute } = await batchFixture(t)
  const template = await add('Верхняя граница')
  await withTenant(db, smoke.north, async (tx) => {
    await sql`with created as (insert into public.issues(tenant_id,project_id,key,type_id,status_id,summary,creator_id,reporter_id,priority_id,workflow_version_id)
    select i.tenant_id,i.project_id,'SHOP-'||n,i.type_id,i.status_id,i.summary,i.creator_id,i.reporter_id,i.priority_id,i.workflow_version_id
    from public.issues i cross join generate_series(1000,1998) n where i.id=${template.id}::uuid
    returning tenant_id,id,key)
    insert into public.issue_keys(tenant_id,issue_id,key) select tenant_id,id,key from created`.execute(tx)
  })
  const command = edit({ jql: 'project = SHOP' })
  const started = Date.now()
  const prepared = await plan(command)
  t.diagnostic('1000 previews in ' + (Date.now() - started) + ' ms')
  assert.equal(prepared.pending, 1000)
  assert.ok(prepared.has_more)
  await add('Лишняя')
  assert.equal((await anna.send(preview, post(command))).statusCode, 422)
  const job = await execute(prepared)
  assert.equal((await anna.send(job + '/cancel', post({}, 1))).statusCode, 200)
  const stored = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('batch_plans').select('id').execute(),
  )
  assert.equal(stored.length, 1)
})

test('W5-02: a transient worker error preserves successful groups, retries only pending rows with current permissions', async (t) => {
  const { anna, add, adminUrl, tick, plan, execute, get, grants } = await batchFixture(t)
  const a = await add('Первый пакет'),
    b = await add('Второй пакет')
  const p = await plan(edit(selection(a, b)))
  const job = await execute(p)
  await tick()
  const admin = new pg.Client({ connectionString: adminUrl })
  await admin.connect()
  try {
    await admin.query(`create function stop_batch() returns trigger language plpgsql as $$begin raise exception 'batch test fault';end$$;
       create trigger stop_batch before update on public.issues for each row execute function stop_batch()`)
    await tick()
    await admin.query('drop trigger stop_batch on public.issues')
  } finally {
    await admin.end()
  }
  const failed = (await anna.send(job)).json()
  assert.equal(failed.state, 'FAILED')
  assert.equal(failed.error_code, 'INTERNAL_ERROR')
  assert.deepEqual(
    (await get(p)).data.map((r) => r.state),
    ['SUCCEEDED', 'PENDING'],
  )
  await grants([smoke.anna], 2)
  const retry = await anna.send(job + '/retry', post({}, failed.version))
  assert.equal(retry.statusCode, 200, retry.body)
  await tick()
  assert.equal((await get(p)).succeeded, 2)
  for (const item of [a, b]) assert.equal((await anna.send(url(item))).json().version, 2)
})
