import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { withTenant } from '../../packages/db/src/index.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { apiFixture, smoke } from '../fixtures/api.js'
import { asMember } from '../../packages/domain/src/context.js'
import { beginSignals, readSignals } from '../../packages/domain/src/signals.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import { deliverDigests } from '../../apps/worker/src/digests.js'

const post = (body: unknown) => ({ method: 'POST' as const, body, key: randomUUID() })
const put = (body: unknown, version = 1) => ({ ...post(body), method: 'PUT' as const, version })
const remove = (version = 1) => ({ method: 'DELETE' as const, version, key: randomUUID() })
const saved = { name: 'Платежи', jql: 'project=SHOP ORDER BY issue', columns: ['key', 'summary'] }
const subscription = (recipient_id: string, send_empty = false, timezone = 'UTC') => ({
  recipient_id,
  send_empty,
  timezone,
  schedule: { weekdays: [1, 2, 3, 4, 5, 6, 7], time: '08:00' },
})
const view = { subject_id: smoke.ivan, role: 'VIEW' }

async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const user = await anna.send('/filters', post(saved))
  assert.equal(user.statusCode, 201)
  const filter = user.json()
  const path = '/filters/' + filter.id
  const grant = async (role: string, version = 1) =>
    anna.send(path + '/grants', put({ grants: [{ ...view, role }] }, version))
  return { ...f, anna, ivan, filter, path, grant, subs: path + '/subscriptions' }
}

test('W4-06 W4-05 AC-B1-02: the owner alone grants access; editors can update but never share or delete; replay checks revocation', async (t) => {
  const { anna, ivan, path, filter, grant, subs } = await setup(t)
  const invalid = { ...saved, jql: 'project = SHOP AND sprint IN mystery()' }
  assert.equal((await anna.send('/filters', post(invalid))).statusCode, 422)
  for (const grants of [
    [view, view],
    [{ ...view, subject_id: smoke.anna }],
    [{ ...view, subject_id: randomUUID() }],
    [{ ...view, subject_id: smoke.pavel }],
  ]) {
    assert.equal((await anna.send(path + '/grants', put({ grants }))).statusCode, 422)
  }
  assert.equal((await ivan.send(path + '/grants')).statusCode, 404)
  assert.equal((await grant('VIEW')).json().version, 2)
  const current = (await ivan.send(path)).json()
  assert.equal(current.role, 'VIEW')
  assert.deepEqual((await ivan.send('/filters')).json().data, [current])
  assert.deepEqual((await anna.send(path + '/grants')).json().data, [view])
  assert.equal((await ivan.send(path + '/grants')).statusCode, 403)
  assert.equal(
    (await ivan.send('/favorites/filter/' + filter.id, { method: 'PUT', key: randomUUID() })).statusCode,
    204,
  )
  assert.ok(
    (await ivan.send('/home')).json().favorites.filters.some((f: { id: string }) => f.id === filter.id),
  )
  const edit = (version: number) => ({ ...put({ name: 'Выборка' }, version), method: 'PATCH' as const })
  assert.equal((await ivan.send(path, edit(2))).statusCode, 403)
  assert.equal((await grant('EDIT', 1)).statusCode, 412)
  assert.equal((await grant('EDIT', 2)).json().version, 3)
  const command = edit(3)
  const edited = await ivan.send(path, command)
  assert.equal(edited.statusCode, 200, edited.body)
  assert.equal(edited.json().role, 'EDIT')
  assert.equal((await anna.send(path)).json().name, 'Выборка')
  assert.equal((await ivan.send(path + '/grants', put({ grants: [] }, 4))).statusCode, 403)
  assert.equal((await ivan.send(path, remove(4))).statusCode, 403)
  assert.equal((await ivan.send(subs, post(subscription(smoke.anna)))).statusCode, 403)
  const action = post(subscription(smoke.ivan))
  const created = await ivan.send(subs, action)
  assert.equal(created.statusCode, 201, created.body)
  assert.deepEqual((await ivan.send(subs, action)).json(), created.json())
  assert.equal((await ivan.send(subs, post(subscription(smoke.ivan)))).statusCode, 409)
  assert.equal((await anna.send(path + '/grants', put({ grants: [] }, 4))).json().version, 5)
  for (const target of [path, subs, path + '/grants']) assert.equal((await ivan.send(target)).statusCode, 404)
  assert.equal((await ivan.send(path, command)).statusCode, 404)
  assert.equal((await ivan.send(subs, action)).statusCode, 404)
  assert.deepEqual((await anna.send(subs)).json().data, [])
  assert.deepEqual((await ivan.send('/home')).json().favorites.filters, [])
  assert.equal((await anna.send(path, remove(5))).statusCode, 204)
})

test('AC-W4-02 W4-06 AC-B1-02: concurrent workers commit one digest each, 200 of 205 vs 3, and recheck access on read', async (t) => {
  const { anna, ivan, db, grant, subs, path, filter } = await setup(t)
  const project = '/projects/' + smokeProjects.north
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Руководители', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const issue = (
    await anna.send(project + '/issues', post({ type_id: smokeProjects.bug, summary: 'Общая' }))
  ).json()
  await withTenant(db, smoke.north, async (tx) => {
    await sql`with created as (insert into public.issues(tenant_id,project_id,key,type_id,status_id,summary,creator_id,reporter_id,priority_id,workflow_version_id,security_level_id)
     select i.tenant_id,i.project_id,'SHOP-'||n,i.type_id,i.status_id,case when n<902 then 'Публичная' else 'Скрытая' end,i.creator_id,i.reporter_id,i.priority_id,i.workflow_version_id,
     case when n>=902 then ${level.id}::uuid end
     from public.issues i cross join generate_series(900,1103) n where i.id=${issue.id}::uuid
     returning tenant_id,id,key)
     insert into public.issue_keys(tenant_id,issue_id,key,is_current) select tenant_id,id,key,true from created`.execute(
      tx,
    )
  })
  assert.equal((await grant('VIEW')).statusCode, 200)
  for (const id of [smoke.anna, smoke.ivan])
    assert.equal((await anna.send(subs, post(subscription(id)))).statusCode, 201)
  assert.equal((await anna.send(subs)).json().data.length, 2)
  const mine = (await ivan.send(subs)).json().data
  assert.equal(mine.length, 1)
  const due = new Date(mine[0].next_at)
  assert.equal(await deliverDigests(db, new Date(+due - 1)), 0)
  const done = await Promise.all([deliverDigests(db, due), deliverDigests(db, due), deliverDigests(db, due)])
  assert.equal(
    done.reduce((a, b) => a + b, 0),
    2,
  )
  assert.equal(await deliverDigests(db, due), 0)
  const list = '/filter-digests'
  const first = (await anna.send(list)).json().data
  const second = (await ivan.send(list)).json().data
  assert.equal(first.length, 1)
  assert.equal(second.length, 1)
  const own = (await anna.send(list + '/' + first[0].id)).json()
  const shared = (await ivan.send(list + '/' + second[0].id)).json()
  assert.equal(own.filter_id, filter.id)
  assert.equal(own.issues.length, 200)
  assert.equal(own.issues[0].key, 'SHOP-1000')
  assert.equal(shared.issues.length, 3)
  assert.doesNotMatch(JSON.stringify(shared), /Скрытая/)
  assert.equal((await ivan.send(list + '/' + first[0].id)).statusCode, 404)
  await withTenant(db, smoke.north, async (tx) => {
    await tx.updateTable('issues').set({ security_level_id: level.id }).where('id', '=', issue.id).execute()
  })
  const revised = (await ivan.send(list + '/' + second[0].id)).json()
  assert.equal(revised.issues.length, 2)
  assert.equal((await anna.send(path + '/grants', put({ grants: [] }, 2))).statusCode, 200)
  assert.equal((await ivan.send(list + '/' + second[0].id)).statusCode, 404)
  assert.deepEqual((await ivan.send(list)).json().data, [])
  assert.equal(await deliverDigests(db, new Date(+due + 86400000)), 1)
  assert.equal((await anna.send(list + '?limit=1')).json().has_more, true)
  assert.deepEqual((await ivan.send(list)).json().data, [])
})

test('W4-06 A2-05: empty digests are opt-in, suppressed on deactivation; owners can cancel schedules', async (t) => {
  const { anna, ivan, db, grant, subs } = await setup(t)
  assert.equal((await grant('VIEW')).statusCode, 200)
  const input = subscription(smoke.ivan, true, 'Asia/Kathmandu')
  for (const bad of [
    { timezone: '+03:00' },
    { timezone: 'No/Such' },
    { schedule: { weekdays: [1, 1], time: '10:00' } },
    { schedule: { weekdays: [], time: '00:00' } },
    { schedule: { weekdays: [1], time: '25:00' } },
  ]) {
    assert.equal((await ivan.send(subs, post({ ...input, ...bad }))).statusCode, 422)
  }
  const first = (await ivan.send(subs, post(input))).json()
  assert.match(first.next_at, /T02:15:00/)
  const second = (await anna.send(subs, post(subscription(smoke.anna)))).json()
  const now = new Date(Math.max(Date.parse(first.next_at), Date.parse(second.next_at)))
  assert.equal(await deliverDigests(db, now), 2)
  assert.deepEqual((await anna.send('/filter-digests')).json().data, [])
  const batch = (await ivan.send('/filter-digests')).json().data
  assert.equal(batch.length, 1)
  assert.deepEqual((await ivan.send('/filter-digests/' + batch[0].id)).json().issues, [])
  assert.equal((await ivan.send('/subscriptions/' + second.id, remove())).statusCode, 404)
  assert.equal((await anna.send('/subscriptions/' + second.id, remove(2))).statusCode, 412)
  assert.equal((await anna.send('/subscriptions/' + second.id, remove())).statusCode, 204)
  await withTenant(db, smoke.north, async (tx) => {
    await tx.updateTable('memberships').set({ state: 'DISABLED' }).where('user_id', '=', smoke.ivan).execute()
  })
  assert.equal(await deliverDigests(db, new Date(+now + 86400000)), 1)
  const result = await withTenant(db, smoke.north, (tx) =>
    sql`select id from public.filter_digests`.execute(tx),
  )
  assert.equal(result.rows.length, 1)
  assert.equal((await anna.send('/subscriptions/' + first.id, remove())).statusCode, 204)
  assert.deepEqual((await anna.send(subs)).json().data, [])
})

test('W4-06 A3-06: the same JQL resolves dates and currentUser per recipient; only that recipient receives the stream id', async (t) => {
  const { anna, ivan, path, db, config, grant, subs, filter } = await setup(t)
  const jql = 'project=SHOP AND assignee=currentUser() AND due < startOfDay() ORDER BY due ASC'
  assert.equal((await grant('VIEW')).statusCode, 200)
  const subject = { tenant_id: smoke.north, user_id: smoke.ivan, trace_id: randomUUID() }
  await drainOnce(db, { maxPerTenant: 100 })
  const before = await asMember(db, subject, (tx, ctx) => beginSignals(tx, ctx, config.SESSION_SECRET))
  const edit = await anna.send(path, { ...put({ jql }, 2), method: 'PATCH' })
  assert.equal(edit.statusCode, 200)
  const target = '/projects/' + smokeProjects.north + '/issues'
  for (const assignee_id of [smoke.anna, smoke.ivan]) {
    for (const due_date of ['2030-03-09', '2030-03-10']) {
      const result = await anna.send(
        target,
        post({ type_id: smokeProjects.bug, summary: assignee_id + ' ' + due_date, due_date, assignee_id }),
      )
      assert.equal(result.statusCode, 201, result.body)
    }
  }
  await anna.send(subs, post(subscription(smoke.anna, true, 'America/New_York')))
  await ivan.send(subs, post(subscription(smoke.ivan, true, 'Asia/Kathmandu')))
  const now = new Date('2030-03-10T21:00:00Z')
  assert.equal(await deliverDigests(db, now), 2)
  const inbox = '/filter-digests'
  const digest = async (client: typeof anna) => {
    const { id } = (await client.send(inbox)).json().data[0]
    return (await client.send(inbox + '/' + id)).json()
  }
  const a = await digest(anna),
    i = await digest(ivan)
  assert.deepEqual(
    a.issues.map((v: { summary: string }) => v.summary),
    [smoke.anna + ' 2030-03-09'],
  )
  assert.deepEqual(
    i.issues.map((v: { summary: string }) => v.summary),
    [smoke.ivan + ' 2030-03-09', smoke.ivan + ' 2030-03-10'],
  )
  await drainOnce(db, { maxPerTenant: 100 })
  const result = await asMember(db, subject, (tx, ctx) => readSignals(tx, ctx, before.position))
  const messages = result.messages.map((m) => m.signal)
  assert.deepEqual(
    messages.filter((m) => m.type === 'digest.created').map((m) => m.id),
    [i.id],
  )
  assert.deepEqual(
    messages.filter((m) => m.type === 'filter.updated').map((m) => m.id),
    [filter.id],
  )
  assert.ok(!JSON.stringify(messages).includes(a.id))
  await withTenant(db, smoke.north, (tx) =>
    tx.updateTable('filters').set({ jql: 'sprint in missing()' }).where('id', '=', filter.id).execute(),
  )
  assert.equal(await deliverDigests(db, new Date(+now + 86400000)), 2)
  assert.equal((await ivan.send(inbox)).json().data.length, 1)
})
