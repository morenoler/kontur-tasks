import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { DialogueLink, DialogueReceipt } from '../../packages/contracts/src/portal-dialogues.js'
import type { PortalRequest } from '../../packages/contracts/src/service.js'
import { withTenant } from '../../packages/db/src/index.js'
import { expireAi } from '../../packages/domain/src/ai-lifecycle.js'
import { smoke } from '../fixtures/api.js'
import { dialogueDesk, answer, prompt, route, link } from '../fixtures/dialogue.js'
import { call, post } from '../fixtures/service-wire.js'

test('S1-10 AC-S1-04 AC-Q2-08: two questions, model disabled, parallel confirmation and late retries resolve to a single ticket and a single dialogue charge', async (t) => {
  const f = await dialogueDesk(t, { monthly_dialogs: 1, retention_hours: 1 })
  const a = await f.publish()
  const start = post(f.start)
  const job = await call<DialogueReceipt>(f.customer, route, start, 201)
  assert.equal(job.state, 'QUEUED')
  assert.deepEqual(await call(f.customer, route, start, 201), job)
  const path = link(job.id)
  assert.equal(
    (await Promise.all([f.runAi(), f.runAi()])).reduce((a, b) => a + b),
    1,
  )
  const first = await f.read(job.id)
  assert.equal(first.state, 'ANSWERED', first.reason ?? '')
  assert.deepEqual(first.turns[0]!.answer, {
    article_id: a.id,
    revision_id: a.published_revision_id,
    title: a.title,
    quote: answer.quote,
  })
  assert.equal(first.draft, null)
  const form = { ...f.input, shared_turn_ids: [] }
  await call(f.customer, path + '/confirm', post(form, first.version), 409)
  await f.next(first, 'Где список заказов?')
  assert.equal(await f.runAi(), 1)
  const second = await f.read(job.id)
  assert.equal(second.state, 'ANSWERED', second.reason ?? '')
  assert.equal(second.turns.length, 2)
  assert.equal(f.peer.calls.length, 2)
  await f.disable()
  const draft = await f.read(job.id)
  assert.equal(draft.state, 'REVIEW')
  assert.equal(draft.reason, 'UNAVAILABLE')
  assert.ok(draft.draft)
  assert.deepEqual(draft.draft.answers, { summary: prompt, description: prompt })
  assert.equal(draft.draft.form.revision_id, f.input.form_revision_id)
  const chosen = draft.turns[1]!
  const confirmPath = path + '/confirm'
  await call(f.customer, confirmPath, post({ ...form, shared_turn_ids: [randomUUID()] }, draft.version), 422)
  await call(f.customer, confirmPath, post({ ...form, answers: {} }, draft.version), 422)
  await call(f.customer, confirmPath, post({ ...form, form_revision_id: randomUUID() }, draft.version), 409)
  await call(f.customer, confirmPath, post(form, second.version), 412)
  await call(f.customer, confirmPath, post(form), 428)
  const body = {
    ...form,
    shared_turn_ids: [chosen.id],
    answers: { ...draft.draft.answers, summary: 'Заказ для ремонта' },
  }
  const submit = post(body, draft.version)
  const [one, two] = await Promise.all(
    [submit, post(body, draft.version)].map((options) =>
      call<DialogueLink>(f.customer, confirmPath, options),
    ),
  )
  assert.ok(one)
  assert.deepEqual(two, one)
  assert.deepEqual(await call(f.customer, confirmPath, submit), one)
  assert.deepEqual(await f.confirm(draft), one)
  const ticket = await call<PortalRequest>(f.customer, '/portal/help/requests/' + one.id)
  assert.equal(ticket.key, one.key)
  assert.equal(ticket.summary, body.answers.summary)
  const saved = await f.read(job.id)
  assert.equal(saved.state, 'TRANSFERRED')
  assert.deepEqual(saved.request, one)
  assert.deepEqual(saved.turns, [chosen])
  assert.deepEqual((await f.transcript(one.id)).turns, [chosen])
  const usage = await f.usage()
  assert.equal(usage.monthly_dialogs, 1)
  assert.equal(usage.daily_requests, 2)
  assert.equal(usage.data[0]!.metered, 2)
  assert.equal(usage.data[0]!.input_tokens, 250)
  await withTenant(f.db, smoke.north, async (tx) => {
    assert.equal((await tx.selectFrom('service_requests').select('id').execute()).length, 1)
    assert.equal((await tx.selectFrom('ai_dialog_charges').select('id').execute()).length, 1)
    await expireAi(tx, new Date(Date.now() + 3601000))
    assert.equal((await tx.selectFrom('service_dialogue_turns').select('id').execute()).length, 0)
  })
  assert.deepEqual((await f.transcript(one.id)).turns, [])
  assert.deepEqual(await f.confirm(draft), one)
  assert.deepEqual((await f.read(job.id)).request, one)
})

test('S1-10 X4-01: verified customer owns a private dialogue, opt-in applies to individual turns, no customer or tenant data in transport or logs', async (t) => {
  const f = await dialogueDesk(t)
  await f.publish({ title: 'Неопубликованный заказ', body: 'Личный черновик', state: 'DRAFT' })
  await f.publish({
    title: 'Приватный заказ',
    body: 'Только транспортная компания',
    audience: 'ORGANIZATIONS',
    organization_ids: [f.org_id],
  })
  await f.publish({ title: 'Секретный заказ', body: 'Токен: НельзяПередавать' })
  await f.publish({ title: 'English заказ', language: 'en' })
  const noSource = await f.read((await f.begin()).id)
  assert.equal(noSource.reason, 'NO_SOURCE')
  assert.equal(f.peer.calls.length, 0)
  await f.publish()
  const created = await f.begin()
  assert.equal(await f.runAi(), 1)
  const packet = f.peer.calls[0]!.packet
  const payload = JSON.parse(packet.messages[1].content)
  assert.deepEqual(Object.keys(payload).sort(), ['articles', 'mode', 'question', 'service'])
  assert.equal(payload.service, f.portal.services[0]!.name)
  assert.equal(payload.articles.length, 1)
  for (const text of [
    'Личный черновик',
    'Неопубликованный',
    'Приватный',
    'Только транспортная',
    'НельзяПередавать',
    'English заказ',
    smoke.north,
    f.customer_id,
    f.project_id,
    f.org_id,
    f.customer_email,
    f.portal.id,
  ])
    assert.ok(!JSON.stringify(packet).includes(text))
  const first = await f.read(created.id)
  const path = link(created.id)
  await call(f.second, path, {}, 404)
  await call(f.agent, path, {}, 404)
  await call(f.second, path + '/transfer', post({}, first.version), 404)
  await call(f.second, path + '/messages', post({ question: prompt }, first.version), 404)
  await call(f.customer, path + '/messages', post({ question: prompt }, 1), 412)
  await call(f.customer, path + '/messages', post({ question: prompt, ref: 'A1' }, first.version), 422)
  const next = await f.next(first, 'Как изменить заказ?')
  await f.transfer(next)
  assert.equal(await f.runAi(), 0)
  const draft = await f.read(first.id)
  assert.equal(draft.reason, 'BY_CUSTOMER')
  await call(f.second, path + '/confirm', post({ ...f.input, shared_turn_ids: [] }, draft.version), 404)
  const ticket = await f.confirm(draft)
  await call(f.second, '/portal/help/requests/' + ticket.id, {}, 404)
  await call(f.customer, '/service/requests/' + ticket.id + '/dialogue', {}, 403)
  assert.deepEqual((await f.transcript(ticket.id)).turns, [])
  assert.deepEqual((await f.read(first.id)).turns, [])
  assert.equal(f.peer.calls.length, 1)
  const text = /проверить заказ|изменить заказ|НельзяПередавать|Откройте список заказов|discard-private-data/
  assert.doesNotMatch(f.logs.join(' '), text)
  await withTenant(f.db, smoke.north, async (tx) => {
    assert.doesNotMatch(
      JSON.stringify(
        await tx
          .selectFrom('idempotency_records')
          .where('subject_id', '=', f.customer_id)
          .selectAll()
          .execute(),
      ),
      text,
    )
    assert.equal(
      (
        await tx
          .selectFrom('service_dialogue_turns')
          .where('dialogue_id', '=', first.id)
          .select('id')
          .execute()
      ).length,
      0,
    )
  })
})

test('S1-10 X4-01: missing provider, disabled field, unsupported project and sensitive question route to a usable manual draft without inference', async (t) => {
  const f = await dialogueDesk(t, null)
  const offered = async () =>
    (await call<{ services: { can_ask?: boolean }[] }>(f.customer, '/portal/help/catalog')).services[0]!
      .can_ask
  assert.equal(await offered(), undefined)
  await f.publish()
  const before = await f.read((await f.begin()).id)
  assert.equal(before.reason, 'UNAVAILABLE')
  assert.ok(before.draft)
  await f.enable({ field_types: ['SUMMARY'] })
  assert.equal((await f.read((await f.begin()).id)).reason, 'UNAVAILABLE')
  const another = await call<{ id: string }>(
    f.admin,
    '/projects',
    post({ key: 'ALT', kind: 'SERVICE', name: 'Другая поддержка', template: 'SERVICE' }),
    201,
  )
  await f.enable({ project_ids: [another.id] }, 2)
  assert.equal((await f.read((await f.begin()).id)).reason, 'UNAVAILABLE')
  await f.enable({ field_types: ['KNOWLEDGE'] }, 3)
  assert.equal(await offered(), true)
  for (const question of ['Пароль: тайна', 'Проверить заказ +7 (900) 000-12-34', 'Заказ mail@example.org']) {
    const state = await f.read((await f.begin(question)).id)
    assert.equal(state.reason, 'SENSITIVE')
    assert.deepEqual(state.turns, [])
    assert.deepEqual(state.draft?.answers, {})
    assert.ok(!JSON.stringify(state).includes(question))
  }
  assert.equal(await f.runAi(), 0)
  assert.equal(f.peer.calls.length, 0)
  assert.equal((await f.usage()).monthly_dialogs, 0)
  assert.deepEqual((await f.usage()).data, [])
  const ticket = await f.confirm(before)
  assert.equal((await f.read(before.id)).request?.key, ticket.key)
})
