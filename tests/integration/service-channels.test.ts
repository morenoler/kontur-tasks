import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { serviceFixture } from '../fixtures/service.js'
import { smoke } from '../fixtures/api.js'
import { call, post, patch, put } from '../fixtures/service-wire.js'
import { signWebhook } from '../../packages/adapters/src/integration-security.js'
import type {
  ChannelAck,
  ChannelInput,
  ChannelIssued,
  ChannelMessage,
  ChannelReceipt,
  CustomerReview,
} from '../../packages/contracts/src/service-channels.js'
import type { PortalRequest } from '../../packages/contracts/src/service.js'
import { addProfile } from '../../packages/domain/src/service-profiles.js'
import type { QueueRequests } from '../../packages/contracts/src/service-queues.js'

async function setup(t: TestContext) {
  const f = await serviceFixture(t)
  const { admin, project_id, portal, input, customer_email, server } = f
  const root = '/service/projects/' + project_id
  const create = (kind: 'EMAIL' | 'CHAT' | 'WIDGET' = 'EMAIL') =>
    post({
      name: 'Канал ' + kind,
      portal_id: portal.id,
      kind,
      request_type_id: input.request_type_id,
    })
  const command = create()
  const channel = await call<ChannelIssued>(admin, root + '/channels', command, 201)
  assert.ok(channel.signing_secret)
  const endpoint = (id: string) => '/api/v1/tenants/' + smoke.north + '/service/channels/' + id + '/messages'
  const sample = (data: Record<string, unknown> = {}) => ({
    external_event_id: randomUUID(),
    sender_email: customer_email,
    sender_verified: true,
    subject: 'Не приходит код',
    body: 'Требуется помощь',
    ...data,
  })
  function deliver(
    input: unknown,
    target = channel,
    headers: Record<string, string> = {},
    at = Math.floor(Date.now() / 1000),
  ) {
    const raw = typeof input === 'string' ? input : JSON.stringify(input)
    return server.inject({
      method: 'POST',
      url: endpoint(target.id),
      headers: {
        'content-type': 'application/json',
        'x-timestamp': String(at),
        'x-signature': signWebhook(target.signing_secret!, Buffer.from(raw), at),
        ...headers,
      },
      payload: raw,
    })
  }
  async function send(input: unknown, target = channel) {
    const res = await deliver(input, target)
    assert.equal(res.statusCode, 202, res.body)
    return res.json<ChannelAck>()
  }
  return { ...f, root, channel, command, make: create, sample, deliver, send, endpoint }
}

test('S1-02 S1-05 AC-S1-01: simultaneous duplicate mail creates one request, assigning keeps only the urgent queue, duplicate reply creates one SHARED comment', async (t) => {
  const { admin, agent, customer, project_id, project, portal, sample, send, deliver, run, channel } =
    await setup(t)
  const queue = async (name: string, jql: string) =>
    call<{ id: string }>(
      admin,
      '/service/queues',
      post({
        project_id,
        name,
        jql,
        parent_id: null,
        position: 0,
        columns: ['key', 'summary', 'RESOLUTION'],
        sla: null,
      }),
      201,
    )
  const unassigned = await queue('Без исполнителя', 'assignee IS EMPTY')
  const urgent = await queue('Срочные', 'priority = HIGH')
  const rows = (id: string) => call<QueueRequests>(agent, '/service/queues/' + id + '/requests')
  const input = sample()
  const both = await Promise.all([send(input), send(input)])
  assert.deepEqual(both.map((row) => row.duplicate).sort(), [false, true])
  const first = both[0]!
  assert.equal(first.state, 'PROCESSED', JSON.stringify(first))
  assert.ok(first.request_id && first.conversation_id)
  assert.equal(first.request_id, both[1]!.request_id)
  assert.equal((await deliver({ ...input, subject: 'Другие данные' })).statusCode, 409)
  const request = await run(smoke.anna, async (tx) => {
    const rows = await tx.selectFrom('service_requests').selectAll().execute()
    assert.equal(rows.length, 1)
    assert.equal(rows[0]!.channel, 'EMAIL')
    const message = await tx
      .selectFrom('channel_messages')
      .selectAll()
      .where('channel_id', '=', channel.id)
      .executeTakeFirstOrThrow()
    assert.equal(message.payload, null)
    assert.equal(message.attempts, 1)
    return rows[0]!
  })
  assert.equal(request.answers.summary, input.subject)
  assert.equal(request.answers.description, input.body)
  const issue = '/issues/' + request.issue_id
  const version = (await call<{ version: number }>(agent, issue)).version
  const changed = await call<{ version: number }>(
    admin,
    issue,
    patch({ priority_id: project.priorities.find((p) => p.code === 'HIGH')!.id }, version),
  )
  for (const q of [unassigned, urgent])
    assert.deepEqual(
      (await rows(q.id)).data.map((item) => item.id),
      [first.request_id],
    )
  await call(admin, issue, patch({ assignee_id: smoke.ivan }, changed.version))
  assert.equal((await rows(unassigned.id)).total, 0)
  assert.equal((await rows(urgent.id)).total, 1)
  const reply = sample({ conversation_id: first.conversation_id, body: 'Повторно проверил' })
  const result = await send(reply)
  assert.equal(result.request_id, first.request_id)
  assert.equal(result.state, 'PROCESSED')
  assert.equal((await send(reply)).duplicate, true)
  const detail = await call<PortalRequest>(
    customer,
    '/portal/' + portal.slug + '/requests/' + first.request_id,
  )
  assert.deepEqual(
    detail.replies.map((r) => r.body),
    ['Повторно проверил'],
  )
  const forged = await send(
    sample({ sender_email: 'second@north.test', conversation_id: first.conversation_id }),
  )
  assert.equal(forged.reason, 'THREAD_NOT_FOUND')
  assert.equal(forged.request_id, null)
  assert.equal((await send(sample({ subject: 'Re: ' + detail.key }))).reason, 'THREAD_REQUIRED')
  assert.equal((await send(sample({ conversation_id: randomUUID() }))).reason, 'THREAD_NOT_FOUND')
})
test('S1-02: quarantine requires an active verified customer of this brand; retries never let an agent impersonate the sender', async (t) => {
  const { admin, agent, second, customer, portal, channel, sample, send, run, root, customer_id, input } =
    await setup(t)
  const pending = '/portal/' + portal.slug + '/messages',
    inbox = root + '/messages'
  const unknown = await send(sample({ sender_email: 'unknown@north.test' }))
  assert.equal(unknown.state, 'QUARANTINED')
  assert.equal(unknown.reason, 'UNKNOWN_SENDER')
  const mail = sample({ sender_verified: false, answers: input.answers })
  const held = await send(mail)
  assert.equal(held.reason, 'UNVERIFIED_SENDER')
  const retry = '/service/messages/' + held.id + '/retry'
  await call(agent, retry, post({}, held.version), 403)
  await call(agent, inbox, {}, 403)
  const entries = await call<{ data: ChannelMessage[] }>(
    admin,
    inbox + '?state=QUARANTINED&channel_id=' + channel.id,
  )
  assert.equal(entries.data.length, 2)
  const again = await call<ChannelReceipt>(admin, retry, post({}, held.version))
  assert.equal(again.state, 'QUARANTINED')
  const mine = await call<{ data: CustomerReview[] }>(customer, pending)
  assert.equal(mine.data.length, 1)
  assert.equal(mine.data[0]!.body, mail.body)
  assert.equal(mine.data[0]!.is_reply, false)
  const summary = mine.data[0]!.answers.find((answer) => answer.key === 'summary')!
  assert.equal(summary.value, input.answers.summary)
  assert.notEqual(summary.label, summary.key)
  assert.deepEqual((await call<{ data: CustomerReview[] }>(second, pending)).data, [])
  const approve = pending + '/' + held.id + '/confirm'
  await call(second, approve, post({}, again.version), 404)
  await call(customer, approve, post({}, held.version), 412)
  const confirmation = post({}, again.version)
  const routed = await call<ChannelReceipt>(customer, approve, confirmation)
  assert.equal(routed.state, 'PROCESSED')
  assert.deepEqual(await call(customer, approve, confirmation), routed)
  assert.equal((await send(mail)).request_id, routed.request_id)
  assert.equal((await call<{ data: CustomerReview[] }>(customer, pending)).data.length, 0)
  await call(admin, retry, post({}, routed.version), 409)
  await run(smoke.anna, async (tx) => {
    await tx
      .updateTable('customer_profiles')
      .where('user_id', '=', customer_id)
      .set({ active: false })
      .execute()
  })
  const inactive = await send(sample())
  assert.equal(inactive.reason, 'UNKNOWN_SENDER')
  await run(smoke.anna, async (tx) => {
    await tx
      .updateTable('customer_profiles')
      .where('user_id', '=', customer_id)
      .set({ active: true })
      .execute()
  })
  const restored = await call<ChannelReceipt>(
    admin,
    '/service/messages/' + inactive.id + '/retry',
    post({}, inactive.version),
  )
  assert.equal(restored.state, 'PROCESSED')
  await run(smoke.anna, (tx, ctx) => addProfile(tx, ctx, portal.id, smoke.ivan))
  const internal = await send(sample({ sender_email: 'ivan@north.test' }))
  assert.equal(internal.state, 'PROCESSED')
})

test('S1-02: one-time secrets, rotation, invalid signatures and payloads, PAT and disabled SERVICE', async (t) => {
  const { root, admin, agent, channel, command, make, logs, deliver, sample, run } = await setup(t)
  const list = root + '/channels',
    path = '/service/channels/' + channel.id
  await call(agent, list, {}, 403)
  await call(agent, path, patch({ enabled: false }), 403)
  await call(admin, list, post({ ...(command.body as ChannelInput), request_type_id: randomUUID() }), 422)
  const replay = await call<ChannelIssued>(admin, list, command, 201)
  assert.equal(replay.id, channel.id)
  assert.equal(replay.signing_secret, undefined)
  await call(admin, list, make('CHAT'), 201)
  type Channels = { data: ChannelIssued[]; next_cursor: string }
  assert.deepEqual((await call<Channels>(admin, list + '?portal_id=' + randomUUID())).data, [])
  const page = await call<Channels>(admin, list + '?limit=1')
  const next = await call<Channels>(admin, list + '?limit=1&cursor=' + page.next_cursor)
  assert.equal(next.next_cursor, null)
  assert.notEqual(page.data[0]!.id, next.data[0]!.id)
  for (const item of [...page.data, ...next.data]) assert.equal(item.signing_secret, undefined)
  const { token } = await call<{ token: string }>(
    admin,
    '/tokens',
    post({
      name: 'Доставка писем',
      scopes: ['write'],
      expires_at: new Date(Date.now() + 86400000).toISOString(),
    }),
    201,
  )
  const headers = { authorization: 'Bearer ' + token, cookie: undefined, 'x-csrf-token': undefined }
  await call(admin, path, { ...patch({ enabled: false }), headers }, 403)
  const sampleData = sample()
  for (const header of ['cookie', 'authorization'])
    assert.equal((await deliver(sampleData, channel, { [header]: 'abc' })).statusCode, 403)
  assert.equal((await deliver(sampleData, channel, {}, Math.floor(Date.now() / 1000) - 302)).statusCode, 401)
  assert.equal((await deliver(sampleData, channel, { 'x-signature': 'wrong' })).statusCode, 401)
  assert.equal((await deliver('bad json')).statusCode, 400)
  assert.equal((await deliver(sample({ sender_email: 'abc' }))).statusCode, 422)
  assert.equal((await deliver('x'.repeat(262145))).statusCode, 413)
  assert.equal((await deliver(sampleData, { ...channel, id: 'invalid' })).statusCode, 404)
  assert.equal((await deliver(sampleData, { ...channel, id: randomUUID() })).statusCode, 404)
  const rotate = post({}, channel.version)
  const nextKey = await call<ChannelIssued>(admin, path + '/rotate', rotate)
  assert.ok(nextKey.signing_secret && nextKey.signing_secret !== channel.signing_secret)
  assert.equal((await call<ChannelIssued>(admin, path + '/rotate', rotate)).signing_secret, undefined)
  assert.equal((await deliver(sampleData)).statusCode, 401)
  await call(admin, path, patch({ enabled: false }), 412)
  const disabled = await call<ChannelIssued>(admin, path, patch({ enabled: false }, nextKey.version))
  assert.equal(disabled.enabled, false)
  assert.equal((await deliver(sampleData, nextKey)).statusCode, 403)
  const enabled = await call<ChannelIssued>(
    admin,
    path,
    patch({ enabled: true, name: 'Новая почта' }, disabled.version),
  )
  assert.equal(enabled.name, 'Новая почта')
  const stored = await run(smoke.anna, (tx) => tx.selectFrom('service_channels').selectAll().execute())
  for (const key of [channel.signing_secret!, nextKey.signing_secret]) {
    assert.ok(!JSON.stringify(stored).includes(key))
    assert.ok(!logs.join('').includes(key))
  }
  await call(admin, '/organization/features', put({ profile: 'CORE' }))
  assert.equal((await deliver(sampleData, nextKey)).statusCode, 403)
  await call(admin, list, {}, 403)
})
test('S1-02: widget and chat share request forms, recover from disabled routes and isolate conversations', async (t) => {
  const { root, admin, channel, make, input, run, send, sample } = await setup(t)
  const create = (kind: 'CHAT' | 'WIDGET') => call<ChannelIssued>(admin, root + '/channels', make(kind), 201)
  const chat = await create('CHAT'),
    widget = await create('WIDGET')
  const message = sample({ answers: input.answers, form_revision_id: input.form_revision_id })
  const first = await send(message, widget)
  assert.equal(first.state, 'PROCESSED')
  const another = await send(message, chat)
  assert.equal(another.state, 'PROCESSED')
  assert.notEqual(another.request_id, first.request_id)
  assert.equal(
    (await send(sample({ conversation_id: first.conversation_id }), chat)).reason,
    'THREAD_NOT_FOUND',
  )
  assert.equal(
    (await send(sample({ conversation_id: first.conversation_id }), widget)).request_id,
    first.request_id,
  )
  assert.equal((await send(sample({ form_revision_id: randomUUID() }), chat)).reason, 'FORM_CHANGED')
  assert.equal((await send(sample({ answers: { unknown: 'нет поля' } }), widget)).reason, 'INVALID_FORM')
  const toggle = (enabled: boolean) =>
    run(smoke.anna, (tx) =>
      tx.updateTable('request_types').set({ enabled }).where('id', '=', input.request_type_id).execute(),
    )
  await toggle(false)
  const broken = await send(sample())
  assert.equal(broken.state, 'FAILED')
  assert.equal(broken.reason, 'ROUTING_FAILED')
  const path = '/service/channels/' + channel.id
  await call(admin, path, patch({ enabled: false }))
  await toggle(true)
  const retry = '/service/messages/' + broken.id + '/retry'
  const still = await call<ChannelReceipt>(admin, retry, post({}, broken.version))
  assert.equal(still.reason, 'CHANNEL_DISABLED')
  await call(admin, path, patch({ enabled: true }, 2))
  const command = post({}, still.version)
  const recovered = await call<ChannelReceipt>(admin, retry, command)
  assert.equal(recovered.state, 'PROCESSED')
  assert.deepEqual(await call(admin, retry, command), recovered)
  const rows = await run(smoke.anna, (tx) => tx.selectFrom('service_requests').selectAll().execute())
  assert.deepEqual(rows.map((r) => r.channel).sort(), ['CHAT', 'EMAIL', 'WIDGET'])
  assert.deepEqual(rows.find((r) => r.id === first.request_id)!.answers, input.answers)
  const filtered = await call<{ data: ChannelMessage[] }>(
    admin,
    root + '/messages?state=PROCESSED&channel_id=' + channel.id + '&portal_id=' + channel.portal_id,
  )
  assert.deepEqual(
    filtered.data.map((r) => r.request_id),
    [recovered.request_id],
  )
})
