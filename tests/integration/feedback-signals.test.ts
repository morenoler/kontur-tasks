import test from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import type { Page } from '../../packages/contracts/src/client.js'
import type {
  FeedbackItem,
  FeedbackReceipt,
  SignalDetail,
  SignalSummary,
  IdeaSignalPage,
} from '../../packages/contracts/src/feedback.js'
import type { Idea, IdeaDeliveryResult, IdeaProgress } from '../../packages/contracts/src/ideas.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { smoke } from '../fixtures/api.js'
import { feedbackFixture, itemPath, signals, signalPath, part } from '../fixtures/feedback.js'
import { call, post, put, patch } from '../fixtures/service-wire.js'
import { ideaPath, transition } from '../fixtures/ideas.js'
import { creator, discoveryProject } from '../fixtures/discovery.js'

test('S4-05 AC-S4-03: границы фрагментов по кодовым точкам, частичная видимость и смена редакции без переадресации цитат', async (t) => {
  const f = await feedbackFixture(t)
  const { admin, reader, writer } = f
  const first = await f.receive()
  const other = await f.receive('two', {
    customer_id: 'client-2',
    author: 'Закрытый автор',
    organization: 'Чужое название',
    organization_id: 'private',
    body: 'Тайная цитата',
  })
  await f.publish(first)
  const input = {
    project_id: f.project.id,
    title: 'Чужое название',
    excerpts: [part(first.id), part(other.id, 0, 6), part(first.id, 4, 17)],
  }
  await call(writer, signals, post(input), 403)
  for (const excerpts of [
    [part(first.id, 0, 1)],
    [part(first.id, 0, 50)],
    [part(first.id, 6, 3)],
    [part(first.id), part(first.id)],
    [part(first.id, 0, 4002)],
    [],
  ])
    await call(admin, signals, post({ ...input, excerpts }), 422)
  await call(admin, signals, post({ ...input, excerpts: [part(randomUUID())] }), 404)
  const second = await call<ProjectDetail>(admin, '/projects', post(discoveryProject('OTHER')), 201)
  await call(admin, signals, post({ ...input, project_id: second.id }), 404)
  await call(admin, '/projects/' + second.id + '/feedback/items', post(f.feedbackInput), 404)
  const submit = post(input)
  const created = await call<FeedbackReceipt>(admin, signals, submit, 201)
  assert.deepEqual(await call(admin, signals, submit, 201), created)
  const path = signalPath(created.id)
  const full = await call<SignalDetail>(admin, path)
  assert.deepEqual(
    full.excerpts.map((x) => x.quote),
    ['📦', 'Тайная', 'Быстрый адрес'],
  )
  assert.equal(full.title, input.title)
  assert.deepEqual([full.customers, full.organizations], [2, 2])
  await call(reader, path, {}, 404)
  const partial = await call<SignalDetail>(writer, path)
  assert.deepEqual(
    partial.excerpts.map((x) => x.quote),
    ['📦', 'Быстрый адрес'],
  )
  assert.deepEqual([partial.title, partial.customers, partial.organizations], [null, 1, 1])
  assert.doesNotMatch(JSON.stringify(partial), /Чужое|Тайная|Закрытый|client-2|private/)
  assert.equal((await call<Page<SignalSummary>>(writer, f.existing)).data[0]?.title, null)
  const prior = await call<FeedbackItem>(admin, itemPath(first.id))
  const replacement = {
    customer_id: 'new',
    organization_id: 'other',
    organization: 'Озеро',
    author: 'Новый автор',
    body: 'совершенно иная строка',
    readers: [smoke.ivan],
    occurred_at: prior.occurred_at,
  }
  await call(writer, itemPath(first.id), put(replacement, prior.version), 403)
  const next = await call<FeedbackReceipt>(admin, itemPath(first.id), put(replacement, prior.version))
  assert.equal((await call<FeedbackItem>(admin, itemPath(first.id))).revision, 2)
  await call(writer, itemPath(first.id), {}, 404)
  await call(writer, path, {}, 404)
  await f.publish(next)
  await call(writer, path, {}, 404)
  const remaining = await call<SignalDetail>(admin, path)
  assert.deepEqual(
    remaining.excerpts.map((x) => x.quote),
    ['Тайная'],
  )
  assert.equal(remaining.title, null)
  await call(admin, signals, post(input), 412)
  const fresh = await f.signal([part(first.id, 0, 10, 2)])
  assert.equal((await call<SignalDetail>(writer, signalPath(fresh.id))).excerpts[0]?.quote, 'совершенно')
  const foreign = await f.login('pavel@south.test')
  foreign.tenant = smoke.south
  await call(foreign, path, {}, 404)
})

test('S4-05 AC-S4-03: несколько идей используют один сигнал, итоги считают уникальные идентификаторы по всем доступным страницам', async (t) => {
  const f = await feedbackFixture(t)
  const { admin, reader, writer } = f
  const a = await f.receive()
  const b = await f.receive('B', { author: 'Ю. Светлова', organization: 'Переименованный клиент' })
  const c = await f.receive('C', { customer_id: 'client-2' })
  const d = await f.receive('D', { customer_id: 'client-3', organization_id: 'org-2' })
  for (const item of [a, b, c]) await f.publish(item)
  const signal = await f.signal([part(a.id), part(b.id)])
  const more = await f.signal([part(a.id), part(c.id), part(d.id)])
  const first = await f.create()
  const second = await f.create({ title: 'Единая форма' })
  const links = ideaPath(first.id) + '/signals'
  const also = ideaPath(second.id) + '/signals'
  const link = post({ signal_id: signal.id }, first.version)
  await call(writer, links, link, 403)
  await call(admin, links, post({ signal_id: randomUUID() }, first.version), 404)
  const attached = await call<FeedbackReceipt>(admin, links, link)
  assert.deepEqual(await call(admin, links, link), attached)
  await call(admin, links, post(link.body, first.version), 412)
  await call(admin, links, post(link.body, attached.version), 409)
  const added = await call<FeedbackReceipt>(admin, links, post({ signal_id: more.id }, attached.version))
  await call(admin, also, post(link.body, second.version))
  const detail = await call<SignalDetail>(admin, signalPath(signal.id))
  assert.deepEqual(detail.ideas.map((i) => i.id).sort(), [first.id, second.id].sort())
  assert.deepEqual([detail.customers, detail.organizations], [1, 1])
  const all = await call<IdeaSignalPage>(admin, links + '?limit=1')
  assert.deepEqual(all.totals, { customers: 3, organizations: 2 })
  assert.equal(all.data.length, 1)
  assert.ok(all.next_cursor)
  const next = '?limit=1&cursor=' + encodeURIComponent(all.next_cursor)
  const page2 = await call<IdeaSignalPage>(admin, links + next)
  assert.deepEqual(page2.totals, all.totals)
  assert.notEqual(all.data[0]?.id, page2.data[0]?.id)
  await call(admin, also + next, {}, 409)
  await call(admin, f.existing + next, {}, 409)
  const allowed = await call<IdeaSignalPage>(writer, links)
  assert.deepEqual(allowed.totals, { customers: 2, organizations: 1 })
  const hidden = await call<IdeaSignalPage>(reader, links)
  assert.deepEqual(hidden, {
    totals: { customers: 0, organizations: 0 },
    data: [],
    has_more: false,
    next_cursor: null,
  })
  assert.doesNotMatch(
    JSON.stringify(await call(reader, ideaPath(first.id) + '/events')),
    /Светлова|Лавандовый|Быстрый адрес|client-1/,
  )
  const remove = { method: 'DELETE' as const, key: randomUUID(), version: added.version }
  await call(admin, links + '/' + randomUUID(), remove, 404)
  const url = links + '/' + signal.id
  assert.equal((await admin.send(url, remove)).statusCode, 204)
  assert.equal((await admin.send(url, remove)).statusCode, 204)
  await call(admin, url, { ...remove, version: added.version + 1, key: randomUUID() }, 404)
  assert.deepEqual((await call<SignalDetail>(admin, signalPath(signal.id))).ideas, [
    { id: second.id, title: second.title },
  ])
  assert.equal((await call<IdeaSignalPage>(admin, also)).data.length, 1)
})

test('S4-05 AC-S4-03: отзыв доступа запрещает повтор прежней команды и не даёт связать скрытый сигнал по UUID', async (t) => {
  const f = await feedbackFixture(t)
  const { writer, admin } = f
  await f.configure(
    { ...f.settings, grants: [creator, { ...creator, user_id: smoke.ivan }] },
    f.config.version,
  )
  const item = await f.receive()
  const granted = await f.publish(item)
  const create = post({ project_id: f.project.id, title: 'Доставка', excerpts: [part(item.id)] })
  const signal = await call<FeedbackReceipt>(writer, signals, create, 201)
  const idea = await f.create()
  const path = ideaPath(idea.id) + '/signals'
  const attach = post({ signal_id: signal.id }, idea.version)
  const version = await call<FeedbackReceipt>(writer, path, attach)
  await f.publish(granted, [], false)
  await call(writer, signals, create, 404)
  await call(writer, path, attach, 404)
  await call(writer, path, post(attach.body, version.version), 404)
  await call(writer, path + '/' + signal.id, { method: 'DELETE', version: version.version }, 404)
  await call(writer, signalPath(signal.id), {}, 404)
  assert.equal((await call<IdeaSignalPage>(writer, path)).data.length, 0)
  assert.equal((await call<IdeaSignalPage>(admin, path)).data.length, 1)
})

test('S4-01 S4-04 S4-05 AC-Q2-07 AC-S4-02 AC-S4-03: из закрытого отзыва до фактического результата через сигнал, идею, эпик и две работы', async (t) => {
  const f = await feedbackFixture(t)
  const { admin, writer, reader } = f
  const item = await f.receive()
  await f.publish(item)
  const signal = await f.signal([part(item.id, 4, 17)])
  const createPath = signalPath(signal.id) + '/ideas'
  const command = post({ ...f.input, mode: 'POINTS' })
  await call(reader, createPath, command, 404)
  await call(writer, createPath, command, 403)
  await call(admin, createPath, post({ ...f.input, effort: 0 }), 422)
  assert.equal((await call<Page<Idea>>(admin, f.list)).data.length, 0)
  const response = await admin.send(createPath, command)
  assert.equal(response.statusCode, 201)
  const idea = response.json<Idea>()
  const path = ideaPath(idea.id)
  assert.ok(String(response.headers.location).endsWith(path))
  assert.equal(idea.version, 2)
  assert.deepEqual(await call(admin, createPath, command, 201), idea)
  assert.equal((await call<Page<Idea>>(admin, f.list)).data.length, 1)
  const evaluating = await call<Idea>(admin, path, patch({ stage: 'EVALUATING' }, idea.version))
  const selected = await call<Idea>(admin, path, patch({ stage: 'SELECTED' }, evaluating.version))
  const epic = await f.task('Адресная книга', null, 'EPIC')
  const first = await f.task('Сохранение адреса', 3, 'TASK', epic.id)
  await f.task('Автозаполнение', 5, 'STORY', epic.id)
  const ancestor = await call<IdeaDeliveryResult>(
    admin,
    path + '/deliveries',
    post({ issue_id: epic.id }, selected.version),
    201,
  )
  const direct = await call<IdeaDeliveryResult>(
    admin,
    path + '/deliveries',
    post({ issue_id: first.id }, ancestor.version),
    201,
  )
  const delivery = await call<Idea>(admin, path, patch({ stage: 'DELIVERING' }, direct.version))
  const done = await transition(admin, await transition(admin, first, 'DOING'), 'DONE')
  assert.equal((await call<IdeaProgress>(reader, path + '/progress')).percent, 37.5)
  assert.equal((await call<IdeaProgress>(reader, path + '/progress?mode=COUNT')).percent, 50)
  assert.equal((await call<Idea>(reader, path)).actual, null)
  const measured = await call<Idea>(
    admin,
    path,
    patch({ stage: 'MEASURED', actual: 82.25, measured_at: '2026-12-12T11:00:00Z' }, delivery.version),
  )
  assert.equal(measured.target, 90)
  await transition(admin, done, 'TODO')
  assert.equal((await call<IdeaProgress>(reader, path + '/progress')).percent, 0)
  assert.equal((await call<Idea>(reader, path)).actual, 82.25)
  assert.equal((await call<SignalDetail>(writer, signalPath(signal.id))).excerpts[0]?.quote, 'Быстрый адрес')
  await call(reader, itemPath(item.id), {}, 404)
  await call(reader, signalPath(signal.id), {}, 404)
  assert.deepEqual((await call<IdeaSignalPage>(reader, path + '/signals')).data, [])
  for (const suffix of ['', '/events', '/signals', '/deliveries'])
    assert.doesNotMatch(
      JSON.stringify(await call(reader, path + suffix)),
      /Светлова|Лавандовый|Быстрый адрес|client-1/,
    )
})
