import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import { asMember } from '../../packages/domain/src/context.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import { beginSignals, readSignals } from '../../packages/domain/src/signals.js'

const project = '/projects/' + smokeProjects.north
const policy = project + '/permission-scheme'
const put = (grants: unknown[], version = 1) => ({
  method: 'PUT' as const,
  body: { bindings: [], grants },
  version,
})
const post = (body: unknown) => ({ method: 'POST' as const, key: randomUUID(), body })
const note = (body: string, parent_id?: string) => post({ body, visibility: 'INTERNAL', parent_id })
const shared = (body: string, parent_id?: string) => post({ body, visibility: 'SHARED', parent_id })
const allow = (user_id: string) => ({ subject: { user_id }, action: 'comment.internal', effect: 'ALLOW' })
const edit = (body: string, version = 1) => ({
  method: 'PATCH' as const,
  version,
  key: randomUUID(),
  body: { body },
})
const mention = (id: string) => '@[Участник](user:' + id + ')'
const actor = (user_id: string) => ({ user_id, tenant_id: smoke.north, trace_id: randomUUID() })

async function setup(t: TestContext, grants: unknown[] = [allow(smoke.ivan), allow(smoke.anna)]) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test'),
    elena = await f.login('elena@north.test')
  const record = await anna.send(
    project + '/issues',
    post({ type_id: smokeProjects.bug, summary: 'Предложение по скидке' }),
  )
  const issue = record.json()
  const comments = '/issues/' + issue.id + '/comments'
  assert.equal((await anna.send(comments, note('Без разрешения'))).statusCode, 403)
  const published = await anna.send(policy, put(grants))
  assert.equal(published.statusCode, 200, published.body)
  return { ...f, anna, ivan, elena, comments, issue }
}

test('B1-05 W2-01 X1-07 A3-06: internal notes, mentions and live signals follow current audience, even on replay', async (t) => {
  const { db, config, anna, ivan, elena, comments, issue } = await setup(t)
  await drainOnce(db, { maxPerTenant: 100 })
  const before = await asMember(db, actor(smoke.ivan), (tx, ctx) =>
    beginSignals(tx, ctx, config.SESSION_SECRET),
  )
  const privateText = 'Согласованная скидка ' + mention(smoke.ivan) + ' ' + mention(smoke.elena)
  const result = await anna.send(comments, note(privateText))
  assert.equal(result.statusCode, 201, result.body)
  const root = result.json()
  const url = '/comments/' + root.id
  assert.equal(root.visibility, 'INTERNAL')
  const command = note('Отвечаю только коллегам', root.id)
  const reply = await ivan.send(comments, command)
  assert.equal(reply.statusCode, 201, reply.body)
  assert.deepEqual((await ivan.send(comments, command)).json(), reply.json())
  assert.equal((await ivan.send(comments, shared('Публично', root.id))).statusCode, 422)
  assert.equal((await ivan.send(comments, note('Глубже', reply.json().id))).statusCode, 422)
  assert.equal((await ivan.send(url, edit('Чужой текст'))).statusCode, 403)
  assert.equal((await elena.send(url, edit('Невидимый текст'))).statusCode, 404)
  assert.equal((await elena.send(comments, note('Прямая отправка'))).statusCode, 403)
  assert.deepEqual((await elena.send('/home')).json().discussions, [])
  const feed = (await ivan.send('/home')).json().discussions
  assert.equal(feed.length, 1)
  assert.equal(feed[0].id, issue.id)
  assert.equal(JSON.stringify(feed).includes(privateText), false)
  assert.deepEqual((await elena.send(comments + '?limit=1')).json(), {
    data: [],
    has_more: false,
    next_cursor: null,
  })
  const alert = (await ivan.send('/notifications')).json().data[0]
  assert.equal(alert.kind, 'MENTIONED')
  assert.deepEqual((await elena.send('/notifications')).json().data, [])
  await withTenant(db, smoke.north, async (tx) => {
    const recipients = await tx
      .selectFrom('notifications')
      .select('user_id')
      .where('comment_id', '=', root.id)
      .execute()
    assert.deepEqual(recipients, [{ user_id: smoke.ivan }])
  })
  await drainOnce(db, { maxPerTenant: 100 })
  const signals = async (user: string) =>
    asMember(db, actor(user), (tx, ctx) => readSignals(tx, ctx, before.position))
  const messages = await signals(smoke.ivan)
  assert.ok(messages.messages.some((m) => m.signal.id === root.id))
  assert.ok(messages.messages.some((m) => m.signal.id === alert.id))
  assert.deepEqual((await signals(smoke.elena)).messages, [])
  assert.equal((await anna.send(policy, put([allow(smoke.anna)], 2))).statusCode, 200)
  assert.deepEqual((await ivan.send(comments)).json().data, [])
  assert.equal((await ivan.send(comments, command)).statusCode, 403)
  assert.equal((await ivan.send(url, edit('Скрыто'))).statusCode, 404)
  assert.deepEqual((await ivan.send('/notifications')).json().data, [])
  assert.equal(
    (await ivan.send('/notifications/' + alert.id, { method: 'PATCH', version: 1, body: { read: true } }))
      .statusCode,
    404,
  )
  assert.ok(!(await ivan.send('/issues/' + issue.id + '/history')).body.includes('скидка'))
  assert.equal((await signals(smoke.ivan)).messages[0]?.signal.type, 'access_changed')
  assert.equal((await anna.send('/comments/' + reply.json().id, edit('Модерация'))).statusCode, 200)
  assert.equal((await anna.send(url, { method: 'DELETE', version: 1 })).statusCode, 204)
  const data = (await anna.send(comments)).json().data
  assert.equal(data[0].body, '')
  assert.ok(data[0].deleted_at)
  assert.equal(data[1].body, 'Модерация')
})

test('B1-04 B1-05 W2-01: internal permission is independent, thread replies can narrow audience and explicit deny wins', async (t) => {
  const { anna, ivan, elena, comments } = await setup(t, [
    { subject: { role: 'member' }, action: 'comment.internal', effect: 'ALLOW' },
    { subject: { role: 'member' }, action: 'comment.shared', effect: 'DENY' },
    allow(smoke.elena),
    { ...allow(smoke.elena), effect: 'DENY' },
  ])
  const root = (await anna.send(comments, shared('Всем'))).json()
  assert.equal((await ivan.send(comments, shared('Обычный'))).statusCode, 403)
  assert.equal((await elena.send(comments, note('Нельзя'))).statusCode, 403)
  const reply = await ivan.send(comments, note('Коллегам', root.id))
  assert.equal(reply.statusCode, 201, reply.body)
  const path = '/comments/' + reply.json().id
  assert.equal((await ivan.send(path, edit('Только участникам'))).statusCode, 200)
  assert.equal((await anna.send(path, edit('Нет доступа', 2))).statusCode, 404)
  assert.equal((await anna.send(comments)).json().data.length, 1)
  assert.equal((await elena.send(comments)).json().data.length, 1)
  const visible = (await ivan.send(comments)).json().data
  assert.equal(visible.length, 2)
  assert.equal(visible[1].body, 'Только участникам')
  assert.equal(visible[1].visibility, 'INTERNAL')
})
