import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import { finish, patch, post, project, setup } from '../fixtures/sprints.js'
import pg from 'pg'
import { smoke } from '../fixtures/api.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { Browser } from '../fixtures/api.js'

const collection = project + '/releases'
const path = (id: string) => '/releases/' + id
const review = (user: Browser, source: string, target_id: string) =>
  user.send(path(source) + '/merge/preview', { method: 'POST', noKey: true, body: { target_id } })
const task = (id: string) => '/issues/' + id
const put = (version: number, fix_ids: string[], affects_ids: string[] = []) => ({
  method: 'PUT' as const,
  version,
  key: randomUUID(),
  body: { fix_ids, affects_ids },
})
const remove = (version = 1) => ({ method: 'DELETE' as const, version, key: randomUUID() })
const plan = async (user: Browser, name: string) => {
  const r = await user.send(collection, post({ name, start_date: '2027-01-12', target_date: '2027-02-02' }))
  assert.equal(r.statusCode, 201, r.body)
  assert.equal(r.json().state, 'PLANNED')
  assert.ok(r.headers.location?.endsWith(r.json().id))
  return r.json<{ id: string }>().id
}
async function link(user: Browser, issue: IssueDetail, fix: string[], affects: string[] = []) {
  const r = await user.send(task(issue.id) + '/releases', put(issue.version, fix, affects))
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().version, issue.version + 1)
  return r.json<IssueDetail>()
}
test('P4-01 P4-03 AC-P4-01: both roles merge once, increment the issue once and keep a tombstone', async (t) => {
  const { anna, ivan, add } = await setup(t)
  const old = await plan(anna, '2.1'),
    next = await plan(anna, '2.2')
  const issue = await link(anna, await add('Ошибка запуска'), [next], [old])
  assert.deepEqual(
    issue.releases.fix.map((r) => r.name),
    ['2.2'],
  )
  assert.deepEqual(
    issue.releases.affects.map((r) => r.name),
    ['2.1'],
  )
  assert.equal((await anna.send(path(old))).json().data.length, 0)
  assert.equal((await anna.send(path(old) + '?kind=AFFECTS')).json().data[0].id, issue.id)
  assert.equal((await anna.send(path(next))).json().data[0].key, issue.key)
  const both = await link(anna, issue, [old, next], [old, next])
  assert.equal((await review(ivan, old, next)).statusCode, 403)
  const preview = await review(anna, old, next)
  assert.equal(preview.statusCode, 200, preview.body)
  assert.deepEqual(preview.json(), {
    source: { id: old, name: '2.1', version: 3 },
    target: { id: next, name: '2.2', version: 3 },
    issue_count: 1,
    fix: { added: 0, duplicates: 1 },
    affects: { added: 0, duplicates: 1 },
  })
  assert.equal((await anna.send(task(issue.id))).json().version, both.version)
  assert.equal((await anna.send(path(old), remove(3))).statusCode, 409)
  const merge = path(old) + '/merge'
  assert.equal((await anna.send(merge, post({ target_id: next, target_version: 2 }, 3))).statusCode, 412)
  assert.equal((await ivan.send(merge, post({ target_id: next, target_version: 3 }, 3))).statusCode, 403)
  const command = post({ target_id: next, target_version: 3 }, 3)
  const r = await anna.send(merge, command)
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().id, next)
  assert.equal(r.json().version, 4)
  assert.equal((await anna.send(merge, command)).statusCode, 200)
  const changed = (await anna.send(task(issue.id))).json()
  assert.equal(changed.version, both.version + 1)
  assert.equal(changed.releases.fix.length, 1)
  assert.equal(changed.releases.affects.length, 1)
  assert.equal(changed.releases.fix[0].id, next)
  assert.equal(changed.releases.affects[0].id, next)
  assert.equal((await anna.send(path(old))).json().release.merged_into_id, next)
  assert.equal((await anna.send(collection)).json().data.length, 1)
  await link(anna, changed, [])
  assert.equal((await anna.send(path(next), remove(5))).statusCode, 409)
})

test('P4-01 P4-02 P4-03 AC-P4-02: 75 percent, change after preview rolls back, MOVE freezes only three delivered issues', async (t) => {
  const { anna, ivan, add } = await setup(t)
  const source = await plan(anna, '2.2'),
    next = await plan(anna, '2.3')
  for (let i = 0; i < 3; i++) await link(anna, await finish(anna, await add('Готово ' + i)), [source])
  const open = await link(anna, await add('Остаток'), [source], [source])
  const ready = path(source) + '/readiness',
    publish = path(source) + '/publish'
  const first = (await anna.send(ready)).json()
  assert.equal(first.progress, 0.75)
  assert.equal(first.counts.DONE, 3)
  assert.equal(first.open[0].id, open.id)
  assert.equal(first.warnings.length, 1)
  assert.ok(first.preview_token)
  const cmd = (preview_token: string, acknowledged_ids = first.warnings.map((w: { id: string }) => w.id)) =>
    post({ preview_token, acknowledged_ids, open_policy: 'MOVE', target_id: next, target_version: 1 }, 5)
  assert.equal((await anna.send(publish, cmd(first.preview_token, []))).statusCode, 422)
  assert.equal((await ivan.send(publish, cmd(first.preview_token))).statusCode, 403)
  assert.equal(
    (await anna.send(task(open.id), patch({ summary: 'Новый остаток' }, open.version))).statusCode,
    200,
  )
  assert.equal((await anna.send(publish, cmd(first.preview_token))).statusCode, 409)
  assert.equal((await anna.send(path(next))).json().data.length, 0)
  const fresh = (await anna.send(ready)).json()
  const request = cmd(fresh.preview_token)
  const result = await anna.send(publish, request)
  assert.equal(result.statusCode, 200, result.body)
  assert.equal(result.json().items.length, 3)
  assert.equal(result.json().decision.open_policy, 'MOVE')
  assert.equal(result.json().release.state, 'RELEASED')
  assert.equal((await anna.send(publish, request)).statusCode, 200)
  const changed = (await anna.send(task(open.id))).json()
  assert.equal(changed.status_id, open.status_id)
  assert.equal(changed.releases.fix[0].id, next)
  assert.equal(changed.releases.affects[0].id, source)
  assert.equal((await anna.send(path(next))).json().data.length, 1)
  const after = (await anna.send(path(source))).json()
  assert.equal(after.data.length, 3)
  assert.equal(after.snapshot.items.length, 3)
  const issue = after.data[0]
  assert.equal((await anna.send(task(issue.id) + '/releases', put(issue.version, []))).statusCode, 409)
  assert.equal((await anna.send(task(open.id) + '/releases', put(changed.version, [source]))).statusCode, 409)
  const found = await link(anna, await add('Регрессия'), [], [source])
  assert.equal(found.releases.affects[0]?.state, 'RELEASED')
  assert.equal((await anna.send(path(source) + '?kind=AFFECTS')).json().data.length, 2)
})

test('P4-01 P4-03: normalized names, inclusive dates, paging, guarded edits, archive and deletion', async (t) => {
  const { anna, ivan, add } = await setup(t)
  const id = await plan(anna, '  Сентябрь  ')
  assert.equal((await anna.send(collection, post({ name: ' сентЯБРЬ ' }))).statusCode, 409)
  assert.equal((await ivan.send(collection, post({ name: 'Нельзя' }))).statusCode, 403)
  assert.equal(
    (await anna.send(collection, post({ name: 'Рано', start_date: '2027-02-20', target_date: '2027-01-20' })))
      .statusCode,
    422,
  )
  const url = path(id)
  assert.equal((await anna.send(url, patch({ start_date: '2027-02-03' }))).statusCode, 422)
  const edited = await anna.send(url, patch({ start_date: '2027-02-02', description: 'Примечания' }))
  assert.equal(edited.statusCode, 200, edited.body)
  assert.equal(edited.json().name, 'Сентябрь')
  assert.equal((await anna.send(url, patch({ name: 'Новое имя' }))).statusCode, 412)
  const other = await plan(anna, 'Ноябрь')
  const one = (await anna.send(collection + '?state=PLANNED&limit=1')).json()
  const two = (
    await anna.send(collection + '?state=PLANNED&limit=1&cursor=' + encodeURIComponent(one.next_cursor))
  ).json()
  assert.notEqual(two.data[0].id, one.data[0].id)
  assert.equal(two.has_more, false)
  assert.equal((await anna.send(url + '/archive', post({}, 2))).statusCode, 200)
  assert.equal((await anna.send(collection)).json().data[0].id, other)
  assert.equal((await anna.send(collection + '?archived=true')).json().data[0].id, id)
  const issue = await add('Проба')
  const save = task(issue.id) + '/releases'
  assert.equal((await anna.send(save, put(1, [id]))).statusCode, 409)
  assert.equal((await anna.send(save, put(1, [randomUUID()]))).statusCode, 422)
  assert.equal((await anna.send(save, put(1, [other, other]))).statusCode, 422)
  const restored = await anna.send(url + '/restore', post({}, 3))
  assert.equal(restored.json().archived_at, null)
  assert.equal((await anna.send(url, remove(4))).statusCode, 204)
  assert.equal((await anna.send(url)).statusCode, 404)
  assert.notEqual(await plan(anna, 'Сентябрь'), id)
})

test('P4-02 P4-03: no empty publication, explicit KEEP reason, subtask warnings and immutable snapshot', async (t) => {
  const { anna, add, child, db } = await setup(t)
  const id = await plan(anna, '1.1'),
    target = await plan(anna, '1.2'),
    url = path(id)
  const preview = async () => (await anna.send(url + '/readiness')).json()
  const empty = await preview()
  assert.equal(empty.progress, null)
  const keep = { open_policy: 'KEEP', acknowledged_ids: [], preview_token: empty.preview_token }
  assert.equal((await anna.send(url + '/publish', post(keep, 1))).statusCode, 422)
  const issue = await link(anna, await add('Первое исправление'), [id])
  await add('Проверка', null, { type_id: child, parent_id: issue.id })
  const r = await preview()
  assert.equal(r.subtasks.length, 1)
  assert.equal(r.warnings.length, 2)
  const params = {
    ...keep,
    preview_token: r.preview_token,
    acknowledged_ids: r.warnings.map((w: { id: string }) => w.id),
  }
  const publish = (fields: object) => anna.send(url + '/publish', post({ ...params, ...fields }, 2))
  assert.equal((await publish({ open_policy: 'MOVE', target_id: target, target_version: 1 })).statusCode, 422)
  assert.equal((await anna.send(path(target))).json().data.length, 0)
  assert.equal((await publish({})).statusCode, 422)
  const result = await publish({ reason: 'Доступно только для тестирования' })
  assert.equal(result.statusCode, 200, result.body)
  assert.equal(result.json().items[0].category, 'TODO')
  await anna.send(task(issue.id), patch({ summary: 'После релиза' }, issue.version))
  const recorded = (await anna.send(url)).json()
  assert.equal(recorded.snapshot.items[0].summary, 'Первое исправление')
  assert.equal(recorded.data[0].summary, 'После релиза')
  assert.equal((await anna.send(url + '/archive', post({}, 3))).statusCode, 200)
  assert.equal((await anna.send(url + '/restore', post({}, 4))).json().state, 'RELEASED')
  assert.equal((await anna.send(url, remove(5))).statusCode, 409)
  await withTenant(db, smoke.north, async (tx) => {
    const events = await tx
      .selectFrom('outbox_events')
      .select('event_type')
      .where('aggregate_id', '=', id)
      .where('event_type', '=', 'release.published')
      .execute()
    assert.equal(events.length, 1)
  })
})

test('P4-01 P4-02 B1-05: a manager missing a FIX sees only visible totals, cannot publish and loses access to the snapshot item', async (t) => {
  const { anna, ivan, add } = await setup(t)
  const id = await plan(anna, 'Доступ'),
    url = path(id)
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Руководство', members: [{ user_id: smoke.anna }] }),
    )
  ).json()
  const issue = await link(
    anna,
    await add('Секретный дефект', null, { security_level_id: level.id }),
    [id],
    [id],
  )
  await link(anna, await finish(anna, await add('Публично')), [id])
  const before = (await anna.send(url + '/readiness')).json()
  const keep = {
    open_policy: 'KEEP',
    preview_token: before.preview_token,
    acknowledged_ids: before.warnings.map((w: { id: string }) => w.id),
    reason: 'Внутреннее обоснование',
  }
  const audience = async (user_id: string, version: number) => {
    const changed = await anna.send(
      '/security-levels/' + level.id,
      patch({ members: [{ user_id }] }, version),
    )
    assert.equal(changed.statusCode, 200, changed.body)
  }
  await audience(smoke.ivan, 1)
  const dest = await plan(anna, 'Другая версия')
  const denied = await review(anna, id, dest)
  assert.equal(denied.statusCode, 403, denied.body)
  assert.ok(
    !denied.body.includes('issue_count') &&
      !denied.body.includes(issue.id) &&
      !denied.body.includes('Секретный'),
  )
  const empty = await review(anna, dest, id)
  assert.equal(empty.statusCode, 200, empty.body)
  assert.equal(empty.json().issue_count, 0)
  for (const role of ['fix', 'affects']) assert.deepEqual(empty.json()[role], { added: 0, duplicates: 0 })
  assert.ok(!empty.body.includes(issue.id))
  const limited = (await anna.send(url + '/readiness')).json()
  assert.equal(limited.preview_token, null)
  assert.equal(limited.progress, 1)
  assert.equal(limited.open.length, 0)
  assert.equal((await anna.send(url + '?kind=AFFECTS')).json().data.length, 0)
  assert.equal((await anna.send(url + '/publish', post(keep, 3))).statusCode, 403)
  await audience(smoke.anna, 2)
  const fresh = (await anna.send(url + '/readiness')).json()
  assert.equal(
    (await anna.send(url + '/publish', post({ ...keep, preview_token: fresh.preview_token }, 3))).statusCode,
    200,
  )
  const read = await ivan.send(url)
  assert.equal(read.json().data.length, 1)
  assert.equal(read.json().snapshot.items.length, 1)
  assert.equal(read.json().snapshot.warnings.length, 0)
  assert.ok(
    !read.body.includes(issue.id) && !read.body.includes('Секретный') && !read.body.includes(keep.reason),
  )
})

test('P4-03: a shared plan dependency blocks deleting or merging a planned release', async (t) => {
  const { anna, adminUrl } = await setup(t)
  const id = await plan(anna, 'Связанный выпуск'),
    other = await plan(anna, 'Назначение')
  const client = new pg.Client({ connectionString: adminUrl })
  await client.connect()
  try {
    await client.query("SELECT set_config('app.tenant_id',$1,false)", [smoke.north])
    await client.query(
      `with portfolio as (
           insert into public.plans(tenant_id,author_id,name,start_date,end_date,timezone)
           values ($1,$2,'План','2027-01-01','2027-05-01','UTC') returning id
         ), snapshot as (
           insert into public.plan_snapshots(tenant_id,plan_id,snapshot_at,sources)
           select $1,id,now(),'[]' from portfolio returning plan_id,id
         ), scenario as (
           insert into public.plan_scenarios(tenant_id,plan_id,snapshot_id,snapshot_at,name,view_settings)
           select $1,plan_id,id,now(),'Проверка','{}' from snapshot returning id
         ), p as (
           insert into public.plan_releases(tenant_id,scenario_id,name)
           select $1,id,'Общий выпуск' from scenario returning id
         ) insert into public.plan_release_members(tenant_id,plan_release_id,release_id) select $1,id,$3 from p`,
      [smoke.north, smoke.anna, id],
    )
  } finally {
    await client.end()
  }
  assert.equal((await anna.send(path(id), remove())).statusCode, 409)
  assert.equal((await review(anna, id, other)).statusCode, 409)
  assert.equal(
    (await anna.send(path(id) + '/merge', post({ target_id: other, target_version: 1 }, 1))).statusCode,
    409,
  )
})
