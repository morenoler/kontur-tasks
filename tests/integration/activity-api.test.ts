import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke, type Browser } from '../fixtures/api.js'
import { seedProjects, smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { asMember } from '../../packages/domain/src/context.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import { beginSignals, readSignals, eventCursor } from '../../packages/domain/src/signals.js'
import type {
  IssueDetail,
  Transition,
  IssueComment,
  HistoryEntry,
} from '../../packages/contracts/src/types.js'
import type { Page } from '../../packages/contracts/src/client.js'
import type { NotificationItem } from '../../packages/domain/src/notifications.js'

const project = '/projects/' + p.north
const tag = (id: string) => '@[Адресат](user:' + id + ')'
async function prepare(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test')
  const result = await anna.send(project + '/issues', {
    method: 'POST',
    body: {
      type_id: p.bug,
      summary: 'Чек без заказа',
      description: tag(smoke.ivan),
      assignee_id: smoke.ivan,
    },
  })
  assert.equal(result.statusCode, 201, result.body)
  const issue = result.json<IssueDetail>()
  return { ...f, anna, ivan, issue, item: '/issues/' + issue.id }
}
const setDraft = (user: Browser, path: string, body: string) =>
  user.send(path + '/comment-draft', { method: 'PUT', body: { body } })
test('AC-W2-01 W2-01 W2-02 X1-07: comment commands, personal drafts, typed history, deduplication and visibility after revocation', async (t) => {
  const { anna, ivan, login, item, issue } = await prepare(t)
  const inbox = '/notifications?unread_only=true'
  const mine = (await ivan.send(inbox)).json<Page<NotificationItem>>()
  assert.equal(mine.data.length, 1)
  assert.equal(mine.data[0]?.kind, 'ASSIGNED')
  assert.equal(mine.data[0]?.issue.id, issue.id)
  const note = '/notifications/' + mine.data[0]!.id
  const read = { method: 'PATCH' as const, version: 1, body: { read: true } }
  assert.equal((await anna.send(note, read)).statusCode, 404)
  assert.equal((await ivan.send(note, read)).json().read, true)
  assert.equal((await ivan.send(inbox)).json().data.length, 0)
  assert.equal((await setDraft(anna, item, 'Личный черновик')).statusCode, 200)
  assert.equal((await anna.send(item + '/comment-draft')).json().body, 'Личный черновик')
  assert.equal((await ivan.send(item + '/comment-draft')).json().body, '')
  const comments = item + '/comments'
  const sent = {
    method: 'POST' as const,
    key: randomUUID(),
    body: { body: tag(smoke.ivan) + ' ' + tag(smoke.owner), visibility: 'SHARED' },
  }
  const res = await anna.send(comments, sent)
  assert.equal(res.statusCode, 201, res.body)
  const comment = res.json<IssueComment>()
  assert.deepEqual((await anna.send(comments, sent)).json(), comment)
  assert.equal(res.headers.location, '/api/v1/tenants/' + smoke.north + '/comments/' + comment.id)
  const owner = await login('owner@north.test')
  assert.equal((await owner.send(item)).statusCode, 404)
  assert.equal((await owner.send(inbox)).json().data.length, 0)
  assert.equal((await ivan.send(inbox)).json().data[0].kind, 'MENTIONED')
  const reply = await ivan.send(comments, {
    method: 'POST',
    body: { parent_id: comment.id, body: 'Перепроверю', visibility: 'SHARED' },
  })
  assert.equal(reply.statusCode, 201)
  const edit = await ivan.send(item, {
    method: 'PATCH',
    version: 1,
    body: { summary: 'Первый заказ', due_date: '2027-01-15' },
  })
  assert.equal(edit.statusCode, 200, edit.body)
  const changes = (await anna.send(item + '/history?limit=1')).json<Page<HistoryEntry>>()
  assert.equal(changes.data[0]?.actor.id, smoke.ivan)
  assert.deepEqual(changes.data[0]?.changes.summary, { from: issue.summary, to: 'Первый заказ' })
  assert.ok(changes.has_more)
  const older = (await anna.send(item + '/history?limit=1&cursor=' + changes.next_cursor)).json<
    Page<HistoryEntry>
  >()
  assert.equal(older.data[0]?.action, 'issue.created')
  const url = '/comments/' + comment.id
  assert.equal((await ivan.send(url, { method: 'DELETE', version: 1 })).statusCode, 403)
  assert.equal(
    (await anna.send(url, { method: 'PATCH', version: 1, body: { body: 'Исправлено' } })).statusCode,
    200,
  )
  assert.equal((await anna.send(url, { method: 'DELETE', version: 2 })).statusCode, 204)
  const data = (await ivan.send(comments)).json<Page<IssueComment>>().data
  assert.equal(data.length, 2)
  const tombstone = data.find((c) => c.id === comment.id)!
  assert.ok(tombstone.deleted_at)
  assert.equal(tombstone.body, '')
  assert.equal((await ivan.send(inbox)).json().data.length, 0)
  await anna.send(project + '/members', {
    method: 'PUT',
    version: 1,
    body: { members: [{ user_id: smoke.anna, role: 'project_admin' }] },
  })
  assert.equal((await ivan.send(comments)).statusCode, 404)
  assert.equal((await ivan.send('/notifications')).json().data.length, 0)
  assert.equal((await ivan.send(note, read)).statusCode, 404)
})

test('B3-02 Q1-02: comment and transition commit together, Unicode limits count code points', async (t) => {
  const { anna, item } = await prepare(t)
  const url = item + '/transitions'
  const tr = (await anna.send(url)).json<Page<Transition>>().data[0]!
  const command = {
    method: 'POST' as const,
    key: randomUUID(),
    version: 1,
    body: { transition_id: tr.id, fields: {}, comment: 'Начинаю разбор' },
  }
  assert.equal(
    (await anna.send(url, { ...command, body: { ...command.body, comment: '🚲'.repeat(30001) } })).statusCode,
    422,
  )
  assert.equal((await anna.send(item + '/comments')).json().data.length, 0)
  assert.equal((await anna.send(item + '/history')).json().data.length, 1)
  const moved = await anna.send(url, command)
  assert.equal(moved.statusCode, 200, moved.body)
  assert.deepEqual((await anna.send(url, command)).json(), moved.json())
  assert.equal((await anna.send(item + '/comments')).json().data[0].body, 'Начинаю разбор')
  assert.equal((await anna.send(item + '/history')).json().data.length, 2)
  assert.equal(
    (
      await anna.send(item + '/comments', {
        method: 'POST',
        body: { body: '🚲'.repeat(30000), visibility: 'SHARED' },
      })
    ).statusCode,
    201,
  )
})

test('A3-06: stream positions belong to a user, omit hidden events, reset after grant changes or expiration', async (t) => {
  const { db, config, anna, item, issue } = await prepare(t)
  await drainOnce(db, { maxPerTenant: 50 })
  const actor = { tenant_id: smoke.north, user_id: smoke.ivan, trace_id: randomUUID() }
  const secret = config.SESSION_SECRET
  const position = await asMember(
    db,
    actor,
    async (tx, ctx) => (await beginSignals(tx, ctx, secret)).position,
  )
  const token = await asMember(db, actor, async (_tx, ctx) => eventCursor(secret, ctx, position))
  const foreign = await asMember(db, { ...actor, user_id: smoke.anna }, (tx, ctx) =>
    beginSignals(tx, ctx, secret, token),
  )
  assert.deepEqual(foreign.messages[0]?.signal, { type: 'resync_required' })
  const privateProject = (
    await anna.send('/projects', {
      method: 'POST',
      body: { key: 'HR', name: 'Кадры', kind: 'BUSINESS', template: 'STANDARD' },
    })
  ).json()
  const hidden = await anna.send('/projects/' + privateProject.id + '/issues', {
    method: 'POST',
    body: { type_id: p.bug, summary: 'Скрытая задача' },
  })
  assert.equal(hidden.statusCode, 201, hidden.body)
  const msg = await anna.send(item + '/comments', {
    method: 'POST',
    body: { body: tag(smoke.ivan), visibility: 'SHARED' },
  })
  assert.equal(msg.statusCode, 201)
  await drainOnce(db, { maxPerTenant: 50 })
  const batch = await asMember(db, actor, (tx, ctx) => readSignals(tx, ctx, position))
  if (batch.messages[0]?.signal.type === 'access_changed') {
    assert.deepEqual(
      batch.messages.map((m) => m.signal),
      [{ type: 'access_changed', version: Number(batch.position.revision) }],
    )
  } else {
    assert.deepEqual(batch.messages.map((m) => m.signal.type).sort(), [
      'comment.changed',
      'notification.created',
    ])
  }
  assert.ok(!JSON.stringify(batch).includes(hidden.json().id))
  assert.ok(!JSON.stringify(batch).includes('Скрытая задача'))
  assert.ok(!JSON.stringify(batch).includes(issue.summary))
  const r = await anna.send(project + '/members', {
    method: 'PUT',
    version: 1,
    body: { members: [{ user_id: smoke.anna, role: 'project_admin' }] },
  })
  assert.equal(r.statusCode, 200)
  const after = await asMember(db, actor, (tx, ctx) => readSignals(tx, ctx, batch.position))
  assert.deepEqual(
    after.messages.map((m) => m.signal),
    [{ type: 'access_changed', version: Number(after.position.revision) }],
  )
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 16 * 60 * 1000 })
  const expired = await asMember(db, actor, (tx, ctx) => beginSignals(tx, ctx, secret, token))
  assert.deepEqual(expired.messages[0]?.signal, { type: 'resync_required' })
})

test('A3-06: real HTTP SSE resumes missed changes with an opaque Last-Event-ID and no payload', async (t) => {
  const { db, server, ivan, anna, item, issue } = await prepare(t)
  await drainOnce(db, { maxPerTenant: 50 })
  const origin = await server.listen({ host: '127.0.0.1', port: 0 })
  const url = origin + '/api/v1/tenants/' + smoke.north + '/events'
  async function readUntil(marker: string, last?: string) {
    const res = await fetch(url, {
      headers: { cookie: ivan.cookie, ...(last ? { 'Last-Event-ID': last } : {}) },
      signal: AbortSignal.timeout(6000),
    })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type')!, /text\/event-stream/)
    const reader = res.body!.getReader()
    let text = ''
    try {
      while (!text.includes(marker)) {
        const { value, done } = await reader.read()
        if (done) break
        text += new TextDecoder().decode(value)
      }
    } finally {
      await reader.cancel()
    }
    assert.ok(text.includes(marker))
    return text
  }
  const hello = await readUntil(': ready')
  const token = /^id: (\S+)$/m.exec(hello)?.[1]
  assert.ok(token)
  assert.ok(!token.includes(smoke.ivan))
  const res = await anna.send(item, { method: 'PATCH', version: 1, body: { summary: 'Личные данные' } })
  assert.equal(res.statusCode, 200)
  await drainOnce(db, { maxPerTenant: 50 })
  const live = await readUntil('issue.updated', token)
  const data = live.match(/^data: (.+)$/m)![1]!
  assert.deepEqual(JSON.parse(data), { type: 'issue.updated', id: issue.id, version: 2 })
  assert.ok(!live.includes('Личные данные'))
  assert.ok(!live.includes('payload'))
  await readUntil('resync_required', 'bogus')
})
