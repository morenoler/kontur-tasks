import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { sql } from 'kysely'
import { apiFixture, smoke } from '../fixtures/api.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import type { Job } from '../../packages/contracts/src/jobs.js'
import { runJobBatch } from '../../apps/worker/src/jobs.js'
const post = (body: unknown = {}, version?: number) => ({
  method: 'POST' as const,
  body,
  version,
  key: randomUUID(),
})
async function setup(t: TestContext, n = 3) {
  const f = await apiFixture(t)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test')
  const p = (
    await anna.send('/projects', post({ key: 'PLAN', name: 'План', kind: 'SOFTWARE', template: 'STANDARD' }))
  ).json<ProjectDetail>()
  const root = '/projects/' + p.id
  const body = { type_id: p.types[0]!.id, summary: 'Сбой при отправке' }
  async function add() {
    const res = await anna.send(root + '/issues', post(body))
    assert.equal(res.statusCode, 201, res.body)
    return res.json<IssueDetail>()
  }
  const items: IssueDetail[] = []
  for (let i = 0; i < n; i++) items.push(await add())
  const draft = (await anna.send('/schemes/' + p.scheme_id + '/drafts', post())).json()
  const path = '/drafts/' + draft.id
  const enqueue = async () => {
    const cmd = post({ background: true }, 1)
    const res = await anna.send(path + '/publish', cmd)
    assert.equal(res.statusCode, 202, res.body)
    const { job_id, status_url } = res.json()
    assert.equal(status_url, '/api/v1/tenants/' + smoke.north + '/jobs/' + job_id)
    assert.equal((await anna.send(path + '/publish', cmd)).json().job_id, job_id)
    return '/jobs/' + job_id
  }
  const state = async (url: string) => {
    const res = await anna.send(url)
    assert.equal(res.statusCode, 200, res.body)
    return res.json<Job>()
  }
  const run = () => runJobBatch(f.db, { tenantId: smoke.north, limit: 2 })
  return { ...f, anna, ivan, root, path, p, enqueue, items, add, state, run }
}
test('A3-07 B3-04 B2-06: queued workflow is private and cancellable, blocks archive and commits only in the switch phase', async (t) => {
  const { anna, ivan, root, path, p, enqueue, items, add, state, run, db } = await setup(t)
  const url = await enqueue()
  const before = await state(url)
  assert.equal(before.state, 'QUEUED')
  assert.equal(before.progress, 0)
  assert.equal((await ivan.send(url)).statusCode, 404)
  assert.equal((await ivan.send(url + '/cancel', post({}, 1))).statusCode, 404)
  assert.equal((await ivan.send('/jobs')).json().data.length, 0)
  assert.equal((await anna.send('/jobs')).json().data[0].id, before.id)
  assert.equal((await anna.send(root + '/archive', post({}, p.version))).statusCode, 409)
  assert.equal((await anna.send(path + '/discard', post({}, 1))).statusCode, 409)
  assert.equal((await anna.send(path + '/publish', post({}, 1))).statusCode, 409)
  assert.equal(await run(), 1)
  const running = await state(url)
  assert.equal(running.state, 'RUNNING')
  assert.ok(running.progress > 0 && running.progress < 100)
  assert.equal((await anna.send(url + '/cancel', post({}, 1))).statusCode, 412)
  assert.equal((await anna.send(url + '/cancel', post({}, running.version))).json().state, 'CANCELLED')
  assert.equal(await run(), 0)
  assert.equal((await anna.send(root)).json().scheme_revision, 1)
  assert.equal((await anna.send('/issues/' + items[0]!.id)).json().version, 1)
  const next = await enqueue()
  await run()
  // Edits continue while the worker is preparing. The commit rechecks
  // statuses and includes cards created behind its cursor.
  const first = items[0]!
  const moves = '/issues/' + first.id + '/transitions'
  const start = (await anna.send(moves)).json().data[0]
  assert.equal((await anna.send(moves, post({ transition_id: start.id, fields: {} }, 1))).statusCode, 200)
  const late = await add()
  await run()
  if ((await state(next)).phase === 'PREPARE') await run()
  const switching = await state(next)
  assert.equal(switching.phase, 'SWITCH')
  const denied = await anna.send('/issues/' + first.id, {
    method: 'PATCH',
    body: { summary: 'Новое имя' },
    version: 2,
  })
  assert.equal(denied.statusCode, 409, denied.body)
  assert.equal(denied.json().code, 'CONFIG_MIGRATING')
  assert.equal((await anna.send(root)).json().scheme_revision, 1)
  const count = await Promise.all([run(), run()])
  assert.equal(
    count.reduce((a, b) => a + b, 0),
    1,
  )
  const done = await state(next)
  assert.equal(done.state, 'SUCCEEDED')
  assert.equal(done.progress, 100)
  assert.equal(done.error_count, 0)
  assert.equal((await anna.send(next + '/cancel', post({}, done.version))).statusCode, 409)
  assert.equal((await anna.send(root)).json().scheme_revision, 2)
  assert.equal((await anna.send('/issues/' + late.id)).json().version, 2)
  const changed = (await anna.send('/issues/' + first.id)).json()
  assert.equal(changed.status.code, 'DOING')
  assert.equal(changed.version, 3)
  const pending = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('workflow_migration_items').select('id').execute(),
  )
  assert.equal(pending.length, 0)
})

test('A3-07 B3-04: failed atomic migration keeps the previous revision, unlocks editing and retries from its checkpoint', async (t) => {
  const { anna, root, items, run, state, enqueue, adminUrl, db } = await setup(t)
  const url = await enqueue()
  await run()
  await run()
  assert.equal((await state(url)).phase, 'SWITCH')
  const admin = new pg.Client({ connectionString: adminUrl })
  await admin.connect()
  try {
    await admin.query(`create function stop_publish() returns trigger language plpgsql as $$begin raise exception 'job test fault';end$$;
   create trigger stop_publish before update of workflow_version_id on public.issues for each row execute function stop_publish()`)
    await run()
    await admin.query('drop trigger stop_publish on public.issues')
  } finally {
    await admin.end()
  }
  const failed = await state(url)
  assert.equal(failed.state, 'FAILED')
  assert.equal(failed.error_count, 1)
  assert.ok(!JSON.stringify(failed).includes('job test fault'))
  assert.equal((await anna.send(root)).json().scheme_revision, 1)
  const saved = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('workflow_migration_items').select('id').execute(),
  )
  assert.equal(saved.length, 3)
  const edit = await anna.send('/issues/' + items[0]!.id, {
    method: 'PATCH',
    version: 1,
    body: { summary: 'После сбоя' },
  })
  assert.equal(edit.statusCode, 200, edit.body)
  const retry = await anna.send(url + '/retry', post({}, failed.version))
  assert.equal(retry.statusCode, 200, retry.body)
  assert.equal(retry.json().state, 'QUEUED')
  for (let i = 0; i < 3; i++) if (!(await run())) break
  assert.equal((await state(url)).state, 'SUCCEEDED')
  assert.equal((await anna.send(root)).json().scheme_revision, 2)
  const issue = (await anna.send('/issues/' + items[0]!.id)).json()
  assert.equal(issue.version, 3)
  assert.equal(issue.summary, 'После сбоя')
})

test('A3-07 B3-04: 501 issues automatically stage in multiple batches and can be cancelled just before the switch', async (t) => {
  const { anna, path, state, db, root, p } = await setup(t, 1)
  await withTenant(db, smoke.north, async (tx) => {
    await sql`with created as (insert into public.issues(tenant_id,project_id,key,type_id,status_id,summary,creator_id,reporter_id,priority_id,workflow_version_id)
   select i.tenant_id,i.project_id,'PLAN-'||n,i.type_id,i.status_id,i.summary,i.creator_id,i.reporter_id,i.priority_id,i.workflow_version_id
   from public.issues i cross join generate_series(2,501) n where i.project_id=${p.id}::uuid
   returning tenant_id,id,key)
   insert into public.issue_keys(tenant_id,issue_id,key,is_current)
   select tenant_id,id,key,true from created`.execute(tx)
    await tx.updateTable('projects').set({ next_number: 502 }).where('id', '=', p.id).execute()
  })
  const cmd = await anna.send(path + '/publish', post({}, 1))
  assert.equal(cmd.statusCode, 202, cmd.body)
  const url = '/jobs/' + cmd.json().job_id
  const batch = () => runJobBatch(db, { tenantId: smoke.north })
  await assert.rejects(runJobBatch(db, { limit: 0 }), RangeError)
  assert.equal(await runJobBatch(db, { signal: AbortSignal.abort() }), 0)
  for (let i = 0; i < 3; i++) assert.equal(await batch(), 1)
  const last = await state(url)
  assert.equal(last.phase, 'SWITCH')
  assert.equal((await anna.send(url + '/cancel', post({}, last.version))).statusCode, 200)
  assert.equal(await batch(), 0)
  assert.equal((await anna.send(root)).json().scheme_revision, 1)
  const response = await anna.send(path + '/publish', post({}, 1))
  for (let i = 0; i < 4; i++) assert.equal(await batch(), 1)
  assert.equal((await state('/jobs/' + response.json().job_id)).state, 'SUCCEEDED')
  const page = (await anna.send('/jobs?limit=1')).json()
  const rest = (await anna.send('/jobs?limit=1&cursor=' + encodeURIComponent(page.next_cursor))).json()
  assert.equal(rest.data[0].id, last.id)
  assert.equal((await anna.send(root)).json().scheme_revision, 2)
  const updated = await withTenant(db, smoke.north, (tx) =>
    tx
      .selectFrom('issues')
      .select((eb) => eb.fn.countAll().as('n'))
      .where('version', '=', '2')
      .executeTakeFirstOrThrow(),
  )
  assert.equal(Number(updated.n), 501)
})
test('A3-07 B1-04: access changes stop preparation without exposing results or allowing an unauthorized retry', async (t) => {
  const { anna, root, p, state, run, enqueue } = await setup(t)
  const url = await enqueue()
  await run()
  const grant = await anna.send(root + '/members', {
    method: 'PUT',
    version: p.version,
    body: {
      members: [
        { role: 'project_admin', user_id: smoke.ivan },
        { role: 'viewer', user_id: smoke.anna },
      ],
    },
  })
  assert.equal(grant.statusCode, 200, grant.body)
  await run()
  const failed = await state(url)
  assert.equal(failed.state, 'FAILED')
  assert.equal(failed.error_code, 'FORBIDDEN')
  assert.equal(failed.result_url, null)
  assert.equal((await anna.send(url + '/retry', post({}, failed.version))).statusCode, 409)
  assert.equal((await anna.send(root)).json().scheme_revision, 1)
})
