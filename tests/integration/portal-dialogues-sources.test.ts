import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withTenant } from '../../packages/db/src/index.js'
import { smoke } from '../fixtures/api.js'
import { answer, dialogueDesk, link, prompt } from '../fixtures/dialogue.js'
import { call, patch, post, put } from '../fixtures/service-wire.js'
import { chatAnswer } from '../fixtures/ollama.js'

test('S1-10 S3-05: service and private brand topics rank matching releases locally without sending brand settings or unpublished changes', async (t) => {
  const f = await dialogueDesk(t)
  const preferred = await f.publish({
    title: 'Оплата заказа',
    body: answer.quote + ' Перевод доступен на странице оплаты.',
  })
  await f.publish({ title: 'Завершение заказа', body: 'Откройте вкладку доставки.' })
  const settings = f.settings
  await call(
    f.admin,
    '/service/portals/' + f.portal.id,
    put(
      {
        name: settings.name,
        locale: settings.locale,
        theme: settings.theme,
        enabled: true,
        channels: settings.channels,
        team_ids: [],
        routes: [],
        assistant: 'Оплата. Неотправляемая инструкция.',
      },
      f.portal.version,
    ),
  )
  await call(
    f.admin,
    '/service/articles/' + preferred.id,
    patch({ title: 'Другое название', body: 'Рабочая копия', state: 'DRAFT' }, preferred.version),
  )
  const job = await f.begin()
  assert.equal(await f.runAi(), 1)
  const packet = f.peer.calls[0]!.packet
  const data = JSON.parse(packet.messages[1].content)
  assert.equal(data.articles.length, 2)
  assert.equal(data.articles[0].title, 'Оплата заказа')
  assert.doesNotMatch(JSON.stringify(packet), /Неотправляемая|Другое название|Рабочая копия/)
  const state = await f.read(job.id)
  assert.equal(state.turns[0]?.answer?.article_id, preferred.id)
  assert.equal(state.turns[0]?.answer?.title, preferred.title)
  const other = await f.begin('Что такое аквариум?')
  assert.equal((await f.read(other.id)).reason, 'NO_SOURCE')
})

test('S1-10 X4-01: publication withdrawn before dispatch, during inference and after display never authorizes a stale quote or agent disclosure', async (t) => {
  const f = await dialogueDesk(t)
  const a = await f.publish()
  const withdraw = (id: string, version: number) =>
    call(f.admin, '/service/articles/' + id, patch({ state: 'ARCHIVED' }, version))
  const initial = await f.begin()
  await withdraw(a.id, a.version)
  assert.equal(await f.runAi(), 1)
  assert.equal(f.peer.calls.length, 0)
  assert.equal((await f.read(initial.id)).reason, 'SOURCE_CHANGED')
  const b = await f.publish()
  const next = await f.begin()
  f.reply(async () => {
    await withdraw(b.id, b.version)
    return chatAnswer(answer)
  })
  await f.runAi()
  const changed = await f.read(next.id)
  assert.equal(changed.reason, 'SOURCE_CHANGED')
  assert.equal(changed.turns[0]!.answer, null)
  const c = await f.publish()
  const shown = await f.begin()
  f.reply(() => chatAnswer(answer))
  await f.runAi()
  assert.ok((await f.read(shown.id)).turns[0]!.answer)
  await call(
    f.admin,
    '/service/articles/' + c.id,
    patch(
      {
        state: 'PUBLISHED',
        body: 'Закрытая инструкция',
        audience: 'ORGANIZATIONS',
        organization_ids: [f.org_id],
      },
      c.version,
    ),
  )
  const stale = await f.read(shown.id)
  assert.equal(stale.reason, 'SOURCE_CHANGED')
  assert.doesNotMatch(JSON.stringify(stale), /Закрытая инструкция|Откройте список|Проверка заказа/)
  const turn = stale.turns[0]!
  const ticket = await f.confirm(stale, [turn.id])
  assert.deepEqual((await f.transcript(ticket.id)).turns, [{ ...turn, answer: null }])
  assert.equal((await f.usage()).data[0]?.metered, 2)
  assert.equal((await f.usage()).monthly_dialogs, 3)
})

test('S1-10 AC-Q2-08: disabling provider mid-request preserves customer draft, erases late content, rejects foreign selections and hides retired citations in both views', async (t) => {
  const f = await dialogueDesk(t)
  const source = await f.publish()
  const first = await f.begin()
  await f.runAi()
  const state = await f.read(first.id)
  const other = await f.begin()
  f.reply(async () => {
    await f.disable()
    return chatAnswer(answer)
  })
  await f.runAi()
  const pending = await f.read(other.id)
  assert.equal(pending.reason, 'UNAVAILABLE')
  assert.equal(pending.draft?.answers.summary, prompt)
  assert.equal(pending.turns[0]?.answer, null)
  const prior = await f.read(first.id)
  assert.equal(prior.reason, 'UNAVAILABLE')
  await call(
    f.customer,
    link(first.id) + '/confirm',
    post({ ...f.input, shared_turn_ids: [pending.turns[0]!.id] }, prior.version),
    422,
  )
  const ticket = await f.confirm(prior, [state.turns[0]!.id])
  assert.deepEqual((await f.transcript(ticket.id)).turns, state.turns)
  await call(f.admin, '/service/articles/' + source.id, patch({ state: 'ARCHIVED' }, source.version))
  assert.equal((await f.transcript(ticket.id)).turns[0]?.answer, null)
  assert.equal((await f.read(first.id)).turns[0]?.answer, null)
  await withTenant(f.db, smoke.north, async (tx) => {
    const row = await tx
      .selectFrom('service_dialogue_turns')
      .where('dialogue_id', '=', other.id)
      .selectAll()
      .executeTakeFirstOrThrow()
    assert.equal(row.quote, null)
    assert.equal(row.revision_id, null)
  })
})
