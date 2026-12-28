import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { sql } from 'kysely'
import { runJobBatch } from '../../apps/worker/src/jobs.js'
import { withTenant, type Db } from '../../packages/db/src/index.js'
import { smokeProjects } from '../../packages/db/src/seed-projects.js'
import { smoke, type Browser } from '../fixtures/api.js'
import { members, patch, post, project, setup, start } from '../fixtures/sprints.js'

const day = new Date().toISOString().slice(0, 10)
function query(
  user: Browser,
  extra: Record<string, unknown> = {},
  options: { key?: string; noKey?: boolean } = {},
) {
  return user.send('/reports/query', {
    ...options,
    method: 'POST',
    body: {
      source_type: 'PROJECT',
      source_id: smokeProjects.north,
      report: 'BURNUP',
      from: day,
      to: day,
      unit: 'POINTS',
      timezone: 'UTC',
      ...extra,
    },
  })
}
const tick = (db: Db) => runJobBatch(db, { tenantId: smoke.north })
async function pending(user: Browser, extra: Record<string, unknown> = {}) {
  const accepted = await query(user, extra)
  assert.equal(accepted.statusCode, 202, accepted.body.slice(0, 350))
  const path = '/jobs/' + accepted.json().job_id
  assert.ok(accepted.json().status_url.endsWith(path))
  const status = (await user.send(path)).json()
  assert.equal(status.kind, 'REPORT')
  assert.equal(status.state, 'QUEUED')
  assert.equal(status.result_url, null)
  return path
}
async function populate(db: Db, template: string) {
  await withTenant(db, smoke.north, async (tx) => {
    await sql`with created as (
      insert into public.issues(tenant_id,project_id,key,type_id,status_id,summary,creator_id,reporter_id,priority_id,workflow_version_id,points)
      select i.tenant_id,i.project_id,'SHOP-'||n,i.type_id,i.status_id,'Проверка',i.creator_id,i.reporter_id,i.priority_id,i.workflow_version_id,1
      from public.issues i cross join generate_series(1000,1498) n where i.id=${template}::uuid
      returning tenant_id,id,key,creator_id,status_id
    ), aliases as (
      insert into public.issue_keys(tenant_id,issue_id,key) select tenant_id,id,key from created
    )
    insert into public.issue_changes(tenant_id,issue_id,issue_version,actor_id,kind,after_data)
    select tenant_id,id,1,creator_id,'issue.created',jsonb_build_object('points',1,'status_id',status_id)
    from created`.execute(tx)
  })
}

test('Q1-04 P5-01 A3-07: exactly 500 events stay inline, a queued report freezes visible selection and history, rechecks every result', async (t) => {
  const { anna, ivan, db, add } = await setup(t)
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Руководство', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  await add('Не включать', 100, { security_level_id: level.id })
  const item = await add('Проверка', 3)
  await populate(db, item.id)
  const first = await query(ivan)
  assert.equal(first.statusCode, 200, first.body.slice(0, 300))
  assert.equal(first.json().totals.count, 500)
  assert.equal(first.json().totals.scope, 502)
  const extra = await add('Проверка', 5)
  const path = await pending(ivan, { filters: { jql: 'summary ~ "Проверка"' } })
  assert.equal((await ivan.send(path + '/report')).statusCode, 409)
  assert.equal((await anna.send(path + '/report')).statusCode, 404)
  assert.equal((await ivan.send(path + '/result')).statusCode, 404)
  assert.equal(
    (await anna.send('/issues/' + item.id, patch({ summary: 'Иное', points: 22 }))).statusCode,
    200,
  )
  await add('Проверка', 8)
  assert.equal(await tick(db), 1)
  const job = (await ivan.send(path)).json()
  assert.equal(job.state, 'SUCCEEDED', JSON.stringify(job))
  assert.equal(job.progress, 100)
  assert.ok(job.result_url.endsWith(path + '/report'))
  const answer = await ivan.send(path + '/report')
  assert.equal(answer.statusCode, 200, answer.body.slice(0, 260))
  const result = answer.json()
  assert.equal(result.totals.count, 501)
  assert.equal(result.totals.scope, 507)
  assert.equal(result.filters.jql, 'summary ~ "Проверка"')
  assert.equal(result.expires_at, job.result_expires_at)
  assert.ok(Date.parse(result.as_of) <= Date.parse(job.created_at) + 50)
  assert.deepEqual((await ivan.send(path + '/report')).json(), result)
  assert.equal(
    (await ivan.send('/reports/runs/' + result.run_id + '/items?segment=REMAINING')).statusCode,
    200,
  )
  assert.equal(
    (await anna.send('/issues/' + extra.id, patch({ security_level_id: level.id }))).statusCode,
    200,
  )
  assert.equal((await ivan.send(path + '/report')).statusCode, 410)
  assert.equal(
    (await ivan.send('/reports/runs/' + result.run_id + '/items?segment=REMAINING')).statusCode,
    410,
  )
})

test('Q1-04 A3-07: cancelled reports discard input, expired snapshots do not run, expose data or retry', async (t) => {
  const { anna, db, add } = await setup(t)
  const item = await add('Выпуск', 3)
  await populate(db, item.id)
  await add('Расчёт', 8)
  const first = await pending(anna)
  const cancel = await anna.send(first + '/cancel', post({}, 1))
  assert.equal(cancel.statusCode, 200, cancel.body)
  assert.equal(cancel.json().state, 'CANCELLED')
  assert.equal(await tick(db), 0)
  const rows = () => withTenant(db, smoke.north, (tx) => tx.selectFrom('report_runs').select('id').execute())
  assert.equal((await rows()).length, 0)
  const second = await pending(anna)
  await withTenant(db, smoke.north, (tx) =>
    sql`update public.report_runs set snapshot_at=now()-interval '20 minutes',expires_at=now()-interval '5 minutes'`.execute(
      tx,
    ),
  )
  assert.equal(await tick(db), 1)
  const failed = (await anna.send(second)).json()
  assert.equal(failed.state, 'FAILED')
  assert.equal(failed.error_code, 'LINK_EXPIRED')
  assert.equal((await anna.send(second + '/retry', post({}, failed.version))).statusCode, 410)
  assert.equal((await anna.send(second + '/report')).statusCode, 409)
  const cleared = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('report_runs').select(['event_ids', 'parameters']).executeTakeFirstOrThrow(),
  )
  assert.equal(cleared.event_ids, null)
  assert.deepEqual(cleared.parameters, {})
})

test('Q1-04 P5-03: a large velocity report uses only the events before the request and keeps its original unit', async (t) => {
  const { anna, board, db, add, plan } = await setup(t)
  const item = await add('Счёт', 2)
  const url = await plan('Итерация')
  await anna.send(url + '/members', members([item.id]))
  await anna.send(url + '/start', start())
  const sprint = url.slice(9)
  await withTenant(db, smoke.north, (tx) =>
    sql`insert into public.sprint_events(tenant_id,sprint_id,issue_id,event_type,before_data,after_data)
    select tenant_id,sprint_id,issue_id,'PROGRESS',after_data,after_data
    from public.sprint_events cross join generate_series(1,500)
    where sprint_id=${sprint}::uuid and event_type='START'`.execute(tx),
  )
  const path = await pending(anna, { source_type: 'BOARD', source_id: board, report: 'VELOCITY' })
  assert.equal((await anna.send('/issues/' + item.id, patch({ points: 7 }))).statusCode, 200)
  assert.equal(await tick(db), 1)
  const result = await anna.send(path + '/report')
  assert.equal(result.statusCode, 200, result.body.slice(0, 200))
  assert.equal(result.json().basis, 'SPRINT_EVENTS')
  assert.equal(result.json().series[0].plan, 2)
  assert.equal(result.json().totals.scope, 2)
  const single = await query(anna, { source_type: 'SPRINT', source_id: sprint, report: 'SPRINT' })
  assert.equal(single.statusCode, 200)
  assert.equal(single.json().totals.scope, 7)
})

test('A3-03 A3-04 Q1-04: only durable report jobs require a key and replay never stores a chart or queues twice', async (t) => {
  const { anna, db, add } = await setup(t)
  const source = await add('Основа', 3)
  const key = randomUUID()
  assert.equal((await query(anna, {}, { noKey: true })).statusCode, 200)
  assert.equal((await query(anna, {}, { key })).statusCode, 200)
  const records = () =>
    withTenant(db, smoke.north, (tx) =>
      tx.selectFrom('idempotency_records').select('response_body').where('key', '=', key).execute(),
    )
  assert.deepEqual(await records(), [])
  await populate(db, source.id)
  await add('Ещё одна', 4)
  assert.equal((await query(anna, {}, { noKey: true })).statusCode, 428)
  assert.equal(await tick(db), 0)
  const [a, b] = await Promise.all([query(anna, {}, { key }), query(anna, {}, { key })])
  assert.equal(a.statusCode, 202, a.body.slice(0, 200))
  assert.equal(b.statusCode, 202, b.body.slice(0, 200))
  assert.deepEqual(a.json(), b.json())
  assert.deepEqual(
    (await records()).map((r) => r.response_body),
    [a.json()],
  )
  assert.equal((await query(anna, { unit: 'COUNT' }, { key })).statusCode, 409)
  assert.equal(await tick(db), 1)
  assert.deepEqual((await query(anna, {}, { key })).json(), a.json())
  assert.equal(await tick(db), 0)
})
