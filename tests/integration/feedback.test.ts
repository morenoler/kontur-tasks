import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Page } from '../../packages/contracts/src/client.js'
import type {
  FeedbackItem,
  FeedbackReceipt,
  FeedbackSummary,
  FeedbackSource,
} from '../../packages/contracts/src/feedback.js'
import { smoke } from '../fixtures/api.js'
import { feedbackFixture, itemPath, inputFor, sourcePath } from '../fixtures/feedback.js'
import { call, post, put } from '../fixtures/service-wire.js'

test('S4-05 AC-S4-03: до согласия владельца источника закрыты текст и поиск даже для импортёра, затем учитывается только явный список читателей', async (t) => {
  const f = await feedbackFixture(t)
  const { admin, writer, reader } = f
  await call(writer, f.sources, post({ name: 'Мой', owner_id: smoke.ivan }), 403)
  await call(admin, f.sources, post({ name: 'инТЕрвью', owner_id: smoke.anna }), 409)
  await call(admin, f.sources, post({ name: 'Другой', owner_id: smoke.owner }), 422)
  const other = await f.register('Встречи', smoke.ivan)
  assert.equal((await call<FeedbackSource>(writer, sourcePath(other.id))).owner?.id, smoke.ivan)
  await call(reader, sourcePath(other.id), {}, 404)
  const available = await call<Page<FeedbackSource>>(writer, f.sources)
  assert.deepEqual(available.data, [other])
  const input = { ...inputFor(other.id), readers: [smoke.anna, smoke.elena] }
  const res = await admin.send(f.inbox, post(input))
  assert.equal(res.statusCode, 201)
  const imported = res.json<FeedbackReceipt>()
  assert.ok(String(res.headers.location).endsWith(itemPath(imported.id)))
  assert.equal(res.headers.etag, '"1"')
  const path = itemPath(imported.id)
  const visibility = path + '/audience'
  for (const user of [admin, reader]) {
    await call(user, path, {}, 404)
    await call(user, visibility, put({ readers: input.readers, confirmed: true }), 404)
    assert.deepEqual(
      (await call<Page<FeedbackSummary>>(user, f.inbox + '?q=' + encodeURIComponent('лавандовый'))).data,
      [],
    )
  }
  const privateItem = await call<FeedbackItem>(writer, path)
  assert.equal(privateItem.body, input.body)
  assert.equal(privateItem.can_manage, true)
  assert.equal(privateItem.occurred_at, '2026-10-05T08:30:00.000Z')
  assert.equal(privateItem.approved_at, null)
  assert.deepEqual(privateItem.readers.map((v) => v.id).sort(), input.readers.sort())
  for (const readers of [[], [smoke.ivan], [smoke.owner], [smoke.elena, smoke.elena]])
    await call(writer, visibility, put({ readers, confirmed: true }), 422)
  const first = await f.publish(imported, [smoke.elena], true, writer)
  await call(writer, visibility, put({ readers: [smoke.anna], confirmed: true }), 412)
  await call(admin, path, {}, 404)
  const shared = await call<FeedbackItem>(reader, path)
  assert.equal(shared.can_manage, false)
  assert.ok(shared.approved_at)
  assert.deepEqual(shared.readers, [])
  assert.equal(shared.body, input.body)
  await call(reader, visibility, put({ readers: [smoke.anna], confirmed: true }, first.version), 403)
  const found = await call<Page<FeedbackSummary>>(
    reader,
    f.inbox + '?status=SHARED&q=' + encodeURIComponent('ЛаВаНдОвЫй'),
  )
  assert.equal(found.data.length, 1)
  assert.ok(!('body' in found.data[0]!))
  const update = put({ readers: [smoke.anna], confirmed: true }, first.version)
  const second = await call<FeedbackReceipt>(writer, visibility, update)
  assert.deepEqual(await call(writer, visibility, update), second)
  await call(reader, path, {}, 404)
  await call(admin, path)
  await f.publish(second, [], false, writer)
  await call(admin, path, {}, 404)
  assert.equal((await call<FeedbackItem>(writer, path)).approved_at, null)
  const foreign = await f.login('pavel@south.test')
  foreign.tenant = smoke.south
  await call(foreign, path, {}, 404)
  await call(foreign, sourcePath(other.id), {}, 404)
  await call(foreign, f.inbox, {}, 404)
})

test('S4-05: импорт повторяется без дублей, внешний ключ ограничен источником и проектом, курсор привязан к доступу', async (t) => {
  const f = await feedbackFixture(t)
  const { admin, writer, reader, feedbackInput: input } = f
  const first = post(input)
  const [one, two] = await Promise.all(
    [first, post(input)].map((request) => call<FeedbackReceipt>(admin, f.inbox, request, 201)),
  )
  assert.deepEqual(one, two)
  assert.deepEqual(await call(admin, f.inbox, first, 201), one)
  await call(admin, f.inbox, post({ ...input, body: 'замена' }), 409)
  for (const value of [
    { body: ' ' },
    { body: '\u0000' },
    { source_id: randomUUID() },
    { readers: [smoke.owner] },
    { readers: [smoke.anna] },
    { readers: [smoke.ivan, smoke.ivan] },
  ])
    await call(admin, f.inbox, post({ ...input, ...value }), 'source_id' in value ? 404 : 422)
  await call(writer, f.inbox, post(input), 404)
  await call(reader, f.inbox, post(input), 404)
  const other = await f.register('Аналитика')
  assert.notEqual((await f.receive(input.external_key, { source_id: other.id })).id, one!.id)
  await f.receive('second')
  const page = await call<Page<FeedbackSummary>>(admin, f.inbox + '?limit=1&status=PRIVATE')
  assert.equal(page.data.length, 1)
  assert.ok(page.next_cursor)
  const suffix = '?limit=1&status=PRIVATE&cursor=' + encodeURIComponent(page.next_cursor)
  const next = await call<Page<FeedbackSummary>>(admin, f.inbox + suffix)
  assert.notEqual(next.data[0]?.id, page.data[0]?.id)
  await call(admin, f.inbox + suffix + '&q=a', {}, 409)
  await call(writer, f.inbox + suffix, {}, 409)
  const list = await call<Page<FeedbackSource>>(admin, f.sources + '?limit=1')
  assert.ok(list.next_cursor)
  assert.notEqual(
    (
      await call<Page<FeedbackSource>>(
        admin,
        f.sources + '?limit=1&cursor=' + encodeURIComponent(list.next_cursor),
      )
    ).data[0]?.id,
    list.data[0]?.id,
  )
  await f.publish(one!)
  await call(admin, f.inbox + suffix, {}, 409)
  assert.deepEqual(await f.receive(), one)
  assert.equal((await call<Page<FeedbackSummary>>(admin, f.inbox)).data.length, 3)
  assert.equal((await call<Page<FeedbackSummary>>(writer, f.inbox)).data.length, 1)
})

test('S4-05: исключённый владелец больше не может читать источник, импорт закрыт до восстановления полномочий, журнал не копирует данные клиента', async (t) => {
  const f = await feedbackFixture(t)
  const { admin, writer } = f
  const other = await f.register('Владелец', smoke.ivan)
  const input = { ...inputFor(other.id), readers: [smoke.anna] }
  const imported = await call<FeedbackReceipt>(admin, f.inbox, post(input), 201)
  const opened = await f.publish(imported, [smoke.anna], true, writer)
  await call(admin, itemPath(opened.id))
  await call(
    admin,
    f.path + '/members',
    put({ members: f.members.filter((m) => m.user_id !== smoke.ivan) }, f.assigned.version),
  )
  await call(writer, itemPath(opened.id), {}, 404)
  await call(writer, sourcePath(other.id), {}, 404)
  await call(
    writer,
    itemPath(opened.id) + '/audience',
    put({ readers: [], confirmed: false }, opened.version),
    404,
  )
  assert.equal((await call<FeedbackSource>(admin, sourcePath(other.id))).owner, null)
  await call(admin, f.inbox, post({ ...input, external_key: 'once-more' }), 422)
  const history = await f.run(smoke.anna, async (tx) => ({
    audit: await tx.selectFrom('audit_log').where('target_id', '=', opened.id).select('changes').execute(),
    events: await tx
      .selectFrom('outbox_events')
      .where('aggregate_id', '=', opened.id)
      .select('payload')
      .execute(),
  }))
  assert.equal(history.audit.length, 2)
  assert.equal(history.events.length, 2)
  assert.doesNotMatch(JSON.stringify(history), /Лавандовый|Светлова|адрес|client-1|org-1|📦/u)
})
