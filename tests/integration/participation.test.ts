import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import { asMember } from '../../packages/domain/src/context.js'
import { beginSignals, readSignals } from '../../packages/domain/src/signals.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'

const project = '/projects/' + smokeProjects.north
const post = (body: unknown) => ({ method: 'POST' as const, body, key: randomUUID() })
const put = (enabled = true) => ({ method: 'PUT' as const, body: { enabled }, key: randomUUID() })
const patch = (body: unknown, version = 1) => ({ method: 'PATCH' as const, body, version, key: randomUUID() })
const note = (body: string, visibility = 'SHARED') => post({ body, visibility })

async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test'),
    elena = await f.login('elena@north.test')
  const create = async (extra = {}) => {
    const res = await anna.send(
      project + '/issues',
      post({ type_id: smokeProjects.bug, summary: 'В Избранном', ...extra }),
    )
    assert.equal(res.statusCode, 201, res.body)
    return '/issues/' + res.json().id
  }
  const url = await create()
  const inbox = async (client: typeof anna) =>
    (await client.send('/notifications')).json<{ data: { kind: string }[] }>().data.map((n) => n.kind)
  const drain = async () => {
    await drainOnce(f.db, { maxPerTenant: 100 })
    await drainOnce(f.db, { maxPerTenant: 100 })
  }
  return { ...f, anna, ivan, elena, create, url, inbox, drain }
}

test('W2-04: independent unique votes and private watches, no task edit or stale count on retry', async (t) => {
  const { anna, ivan, elena, url, db, config, drain } = await setup(t)
  const subject = { tenant_id: smoke.north, user_id: smoke.ivan, trace_id: randomUUID() }
  await drain()
  const before = await asMember(db, subject, (tx, ctx) => beginSignals(tx, ctx, config.SESSION_SECRET))
  const watch = put()
  for (const req of [watch, watch, put()]) {
    const res = await elena.send(url + '/watch', req)
    assert.equal(res.statusCode, 200, res.body)
    assert.deepEqual(res.json(), { enabled: true })
  }
  assert.equal((await elena.send(url + '/vote', put())).statusCode, 403)
  const votes = await Promise.all([anna, ivan, ivan].map((c) => c.send(url + '/vote', put())))
  for (const vote of votes) assert.equal(vote.statusCode, 200, vote.body)
  const detail = async (c: typeof anna) => {
    const { watching, voted, vote_count, version } = (await c.send(url)).json()
    return { watching, voted, vote_count, version }
  }
  assert.deepEqual(await detail(elena), { watching: true, voted: false, vote_count: 2, version: 1 })
  assert.deepEqual(await detail(ivan), { watching: false, voted: true, vote_count: 2, version: 1 })
  await drain()
  const signals = await asMember(db, subject, (tx, ctx) => readSignals(tx, ctx, before.position))
  assert.deepEqual(
    signals.messages.map((m) => m.signal),
    [1, 2].map(() => ({ id: url.split('/')[2], type: 'issue.updated', version: 1 })),
  )
  for (const enabled of [false, false])
    assert.deepEqual((await ivan.send(url + '/vote', put(enabled))).json(), { enabled: false })
  assert.deepEqual(await detail(ivan), { watching: false, voted: false, vote_count: 1, version: 1 })
  assert.equal((await anna.send(url, patch({ summary: 'Исправлено' }))).statusCode, 200)
})

test('W2-04 X1-07: project audience, participation, mentions and watchers merge per visible event', async (t) => {
  const { anna, ivan, elena, url, drain, inbox } = await setup(t)
  const notifications = { COMMENTED: ['CREATOR', 'PARTICIPANTS'], UPDATED: ['PARTICIPANTS'] }
  assert.equal((await ivan.send(project, patch({ notifications }))).statusCode, 403)
  for (const rules of [{ UPDATED: ['UNKNOWN'] }, { UPDATED: ['CREATOR', 'CREATOR'] }, { UNKNOWN: [] }])
    assert.equal((await anna.send(project, patch({ notifications: rules }))).statusCode, 422)
  const config = await anna.send(project, patch({ notifications }))
  assert.equal(config.statusCode, 200, config.body)
  assert.deepEqual(config.json().settings.notifications, notifications)
  assert.equal((await ivan.send(url + '/comments', note('Проверю'))).statusCode, 201)
  for (const user of [elena, ivan, anna])
    assert.equal((await user.send(url + '/watch', put())).statusCode, 200)
  const comment = await anna.send(url + '/comments', note(`Спасибо, @[Иван](user:${smoke.ivan})`))
  assert.equal(comment.statusCode, 201, comment.body)
  assert.deepEqual(await inbox(ivan), ['MENTIONED'])
  assert.deepEqual(await inbox(elena), [])
  await drain()
  assert.deepEqual(await inbox(ivan), ['MENTIONED'])
  assert.deepEqual(await inbox(elena), ['WATCHING'])
  assert.deepEqual(await inbox(anna), ['PARTICIPATING'])
  assert.equal((await anna.send(url, patch({ summary: 'Передано' }))).statusCode, 200)
  await drain()
  assert.deepEqual(await inbox(ivan), ['PARTICIPATING', 'MENTIONED'])
  assert.deepEqual(await inbox(elena), ['WATCHING', 'WATCHING'])
  assert.deepEqual(await inbox(anna), ['PARTICIPATING'])
})

test('W2-04: no retroactive subscription, muted or cancelled deliveries, and deleted comment recheck', async (t) => {
  const { anna, ivan, elena, url, inbox, drain } = await setup(t)
  const comments = url + '/comments'
  await anna.send(comments, note('До подписки'))
  for (const c of [elena, ivan]) assert.equal((await c.send(url + '/watch', put())).statusCode, 200)
  await anna.send(comments, note('После подписки'))
  await elena.send(url + '/watch', put(false))
  await elena.send(url + '/watch', put())
  const pref = await ivan.send(
    '/api/v1/me',
    patch({ preferences: { watching: false, participating: false } }),
  )
  assert.equal(pref.statusCode, 200, pref.body)
  const reply = (await anna.send(comments, note('Временный'))).json()
  assert.equal(
    (await anna.send('/comments/' + reply.id, { method: 'DELETE', key: randomUUID(), version: 1 }))
      .statusCode,
    204,
  )
  await drain()
  assert.deepEqual(await inbox(elena), [])
  assert.deepEqual(await inbox(ivan), [])
  await anna.send(comments, note('Текущее'))
  await drain()
  assert.deepEqual(await inbox(elena), ['WATCHING'])
  assert.deepEqual(await inbox(ivan), [])
})

test('AC-B1-02: a queued subscription cannot bypass a group removal or replay its command', async (t) => {
  const { anna, ivan, create, db, drain } = await setup(t)
  const group = (await anna.send('/groups', post({ name: 'Редакторы', user_ids: [smoke.ivan] }))).json()
  const level = await anna.send(
    project + '/security-levels',
    post({ name: 'Доступ редакции', members: [{ role: 'project_admin' }, { group_id: group.id }] }),
  )
  assert.equal(level.statusCode, 201, level.body)
  const url = await create({ security_level_id: level.json().id })
  const req = put()
  assert.equal((await ivan.send(url + '/watch', req)).statusCode, 200)
  assert.equal((await anna.send(url + '/comments', note('Только для редакции'))).statusCode, 201)
  assert.equal((await anna.send('/groups/' + group.id, patch({ user_ids: [] }))).statusCode, 200)
  for (const [path, options] of [
    ['/watch', req],
    ['/watch', put(false)],
    ['/vote', put()],
  ] as const)
    assert.equal((await ivan.send(url + path, options)).statusCode, 404)
  await drain()
  const found = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('notifications').select('id').where('user_id', '=', smoke.ivan).execute(),
  )
  assert.deepEqual(found, [])
})

test('B1-05 W2-04: internal remarks and restricted linked issues never leak via watchers or participants', async (t) => {
  const { anna, ivan, elena, url, create, inbox, drain } = await setup(t)
  const policy = project + '/permission-scheme'
  const grant = (user_id: string) => ({ subject: { user_id }, action: 'comment.internal', effect: 'ALLOW' })
  const publish = async (grants: unknown[], version: number) => {
    const result = await anna.send(policy, {
      method: 'PUT',
      version,
      body: { grants, bindings: [] },
      key: randomUUID(),
    })
    assert.equal(result.statusCode, 200, result.body)
  }
  await publish([grant(smoke.anna), grant(smoke.ivan)], 1)
  for (const user of [ivan, elena]) assert.equal((await user.send(url + '/watch', put())).statusCode, 200)
  assert.equal((await anna.send(url + '/comments', note('Внутреннее дело', 'INTERNAL'))).statusCode, 201)
  await drain()
  assert.deepEqual(await inbox(ivan), ['WATCHING'])
  assert.deepEqual(await inbox(elena), [])
  assert.equal((await anna.send(url + '/comments', note('Ещё одно', 'INTERNAL'))).statusCode, 201)
  await publish(
    [grant(smoke.anna), { subject: { user_id: smoke.elena }, action: 'issue.watch', effect: 'DENY' }],
    2,
  )
  await drain()
  assert.deepEqual(await inbox(ivan), [])
  assert.deepEqual(await inbox(elena), [])
  assert.equal((await elena.send(url + '/watch', put())).statusCode, 403)
  const level = await anna.send(
    project + '/security-levels',
    post({ name: 'Спецпроект', members: [{ role: 'project_admin' }] }),
  )
  assert.equal(level.statusCode, 201, level.body)
  const peer = await create({ security_level_id: level.json().id })
  const linked = await anna.send(url + '/links', {
    ...post({ kind: 'RELATES', target_id: peer.split('/')[2] }),
    version: 1,
  })
  assert.equal(linked.statusCode, 201, linked.body)
  await drain()
  assert.deepEqual(await inbox(ivan), [])
  assert.equal((await anna.send(url + '/comments', note('Общая запись'))).statusCode, 201)
  await drain()
  assert.deepEqual(await inbox(ivan), ['WATCHING'])
  assert.deepEqual(await inbox(elena), [])
})

test('X1-07 W2-04: assignment wins over overlapping project rules, disabling one reason retains another', async (t) => {
  const { anna, ivan, create, inbox, drain } = await setup(t)
  const roles = ['REPORTER', 'ASSIGNEE', 'APPROVERS']
  const notifications = { CREATED: roles, UPDATED: roles, COMMENTED: roles }
  const saved = await anna.send(project, patch({ notifications }))
  assert.equal(saved.statusCode, 200, saved.body)
  assert.equal(
    (await anna.send(project, patch({ notifications }, saved.json().version))).json().version,
    saved.json().version,
  )
  const issue = await create({ assignee_id: smoke.ivan, reporter_id: smoke.ivan })
  await drain()
  assert.deepEqual(await inbox(ivan), ['ASSIGNED'])
  assert.equal((await anna.send(issue, patch({ summary: 'Срочно' }))).statusCode, 200)
  await drain()
  assert.deepEqual(await inbox(ivan), ['PARTICIPATING', 'ASSIGNED'])
  assert.equal((await ivan.send(issue + '/watch', put())).statusCode, 200)
  assert.equal((await anna.send(issue + '/comments', note('Предложение'))).statusCode, 201)
  const disabled = await ivan.send('/api/v1/me', patch({ preferences: { participating: false } }))
  assert.equal(disabled.statusCode, 200, disabled.body)
  await drain()
  assert.deepEqual(await inbox(ivan), ['WATCHING', 'PARTICIPATING', 'ASSIGNED'])
})
