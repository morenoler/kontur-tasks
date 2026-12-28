import test from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import type { Page } from '../../packages/contracts/src/client.js'
import type {
  Idea,
  IdeaDeliveryResult,
  IdeaDelivery,
  IdeaProgress,
} from '../../packages/contracts/src/ideas.js'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { smoke } from '../fixtures/api.js'
import { creator } from '../fixtures/discovery.js'
import { ideaFixture, ideaPath, transition } from '../fixtures/ideas.js'
import { call, post, patch } from '../fixtures/service-wire.js'

test('S4-01 S4-04 AC-S4-02 AC-Q2-07: 3 и 5 баллов, прямые и унаследованные связи, переоткрытие и независимая проверка результата', async (t) => {
  const f = await ideaFixture(t)
  const { admin, reader } = f
  const idea = await f.create({ mode: 'POINTS', level: 0 })
  const path = ideaPath(idea.id)
  const links = path + '/deliveries'
  const progress = (mode?: string) =>
    call<IdeaProgress>(reader, path + '/progress' + (mode ? '?mode=' + mode + '&level=0' : ''))
  assert.deepEqual(await progress(), { mode: 'POINTS', level: 0, percent: null })
  await call(admin, path, patch({ stage: 'DELIVERING' }), 422)
  const evaluating = await call<Idea>(admin, path, patch({ stage: 'EVALUATING' }))
  const selected = await call<Idea>(admin, path, patch({ stage: 'SELECTED' }, evaluating.version))
  await call(admin, path, patch({ stage: 'DELIVERING' }, selected.version), 422)
  const epic = await f.task('Повтор заказа', null, 'EPIC')
  const first = await f.task('Подстановка адреса', 3, 'TASK', epic.id)
  const second = await f.task('Корзина', 5, 'STORY', epic.id)
  const link = await call<IdeaDeliveryResult>(
    admin,
    links,
    post({ issue_id: epic.id }, selected.version),
    201,
  )
  const direct = await call<IdeaDeliveryResult>(admin, links, post({ issue_id: first.id }, link.version), 201)
  const delivery = await call<Idea>(admin, path, patch({ stage: 'DELIVERING' }, direct.version))
  const done = await transition(admin, await transition(admin, first, 'DOING'), 'DONE')
  assert.equal((await progress('COUNT')).percent, 50)
  assert.equal((await progress()).percent, 37.5)
  assert.equal((await call<IdeaProgress>(reader, path + '/progress?level=1&mode=COUNT')).percent, 0)
  assert.equal((await call<IdeaProgress>(reader, path + '/progress?level=-1')).percent, null)
  await call(admin, path + '/progress?level=2', {}, 422)
  const items = await call<Page<IdeaDelivery>>(reader, links + '?limit=1')
  const more = await call<Page<IdeaDelivery>>(reader, links + '?limit=1&cursor=' + items.next_cursor)
  assert.deepEqual([...items.data, ...more.data].map((r) => r.issue.id).sort(), [epic.id, first.id].sort())
  assert.equal((await call<Idea>(admin, path)).actual, null)
  const reopened = await transition(admin, done, 'TODO')
  assert.equal((await progress('COUNT')).percent, 0)
  assert.equal((await progress()).percent, 0)
  for (const task of [reopened, second])
    await transition(admin, await transition(admin, task, 'DOING'), 'DONE')
  assert.equal((await progress()).percent, 100)
  assert.deepEqual(await call(admin, path), delivery)
  const date = '2026-12-26T10:00:00+03:00'
  await call(admin, path, patch({ stage: 'MEASURED' }, delivery.version), 422)
  await call(admin, path, patch({ stage: 'MEASURED', actual: 0 }, delivery.version), 422)
  await call(admin, path, patch({ actual: 10 }, delivery.version), 422)
  await call(admin, path, patch({ stage: 'REJECTED', rejection_reason: 'Поздно' }, delivery.version), 422)
  const measured = await call<Idea>(
    admin,
    path,
    patch({ stage: 'MEASURED', actual: 83.5, measured_at: date }, delivery.version),
  )
  assert.equal(measured.actual, 83.5)
  assert.equal(measured.measured_at, '2026-12-26T07:00:00.000Z')
  assert.equal(measured.target, 90)
  await call(admin, path, patch({ stage: 'EVALUATING' }, measured.version), 422)
})

test('S4-01 S4-04: отклонение, возврат и атомарное создание задачи с проверкой версий и разрешения целевого проекта', async (t) => {
  const f = await ideaFixture(t)
  const { admin, writer, project } = f
  const idea = await f.create({ start_date: '2027-01-02' })
  const path = ideaPath(idea.id)
  const links = path + '/deliveries'
  for (const update of [{ stage: 'REJECTED' }, { rejection_reason: 'Причина' }, { end_date: '2027-01-01' }])
    await call(admin, path, patch(update), 422)
  const rejected = await call<Idea>(
    admin,
    path,
    patch({ stage: 'REJECTED', rejection_reason: 'Мало данных' }),
  )
  assert.equal(rejected.rejection_reason, 'Мало данных')
  const evaluating = await call<Idea>(admin, path, patch({ stage: 'EVALUATING' }, rejected.version))
  assert.equal(evaluating.rejection_reason, null)
  await f.configure(
    { ...f.settings, grants: [creator, { ...creator, user_id: smoke.ivan }] },
    f.config.version,
  )
  const new_issue = {
    project_id: project.id,
    type_id: project.types.find((t) => t.code === 'TASK')!.id,
    summary: 'Проверить адрес',
  }
  const count = () =>
    f.run(
      smoke.anna,
      async (tx) =>
        (await tx.selectFrom('issues').select('id').where('project_id', '=', project.id).execute()).length,
    )
  await call(writer, links, post({ new_issue }, evaluating.version), 403)
  await call(admin, links, post({ issue_id: randomUUID(), new_issue }, evaluating.version), 422)
  await call(admin, links, post({}, evaluating.version), 422)
  await call(
    admin,
    links,
    post({ new_issue: { ...new_issue, type_id: randomUUID() } }, evaluating.version),
    422,
  )
  await call(admin, links, post({ new_issue }, 1), 412)
  assert.equal(await count(), 0)
  const cmd = post({ new_issue }, evaluating.version)
  const result = await call<IdeaDeliveryResult>(admin, links, cmd, 201)
  assert.deepEqual(await call(admin, links, cmd, 201), result)
  assert.equal(await count(), 1)
  assert.equal(result.issue.summary, new_issue.summary)
  assert.equal(result.issue.key, 'IDEA-1')
  await call(admin, links, post({ issue_id: result.issue.id }, result.version), 409)
  const selected = await call<Idea>(admin, path, patch({ stage: 'SELECTED' }, result.version))
  const delivery = await call<Idea>(admin, path, patch({ stage: 'DELIVERING' }, selected.version))
  const remove = { method: 'DELETE' as const, version: delivery.version }
  await call(admin, links + '/' + randomUUID(), remove, 404)
  await call(admin, links + '/' + result.id, remove, 409)
  const other = await f.task('Ещё работа', 0)
  const another = await call<IdeaDeliveryResult>(
    admin,
    links,
    post({ issue_id: other.id }, delivery.version),
    201,
  )
  assert.equal(
    (await admin.send(links + '/' + result.id, { ...remove, version: another.version })).statusCode,
    204,
  )
  assert.equal((await call<IssueDetail>(admin, '/issues/' + result.issue.id)).summary, new_issue.summary)
  assert.equal((await call<IdeaProgress>(admin, path + '/progress?mode=POINTS')).percent, null)
})

test('S4-04 AC-S4-02: закрытая часть набора не раскрывает число задач, пропущенные оценки, архив и корзина исключены корректно', async (t) => {
  const f = await ideaFixture(t)
  const { admin, reader } = f
  const other = await call<ProjectDetail>(
    admin,
    '/projects',
    post({ name: 'Закрытый', key: 'SEC', kind: 'SOFTWARE', template: 'STANDARD' }),
    201,
  )
  const secret = await f.task('Скрытая задача', null, 'TASK', undefined, other)
  const visible = await f.task('Видимая задача', 2)
  const idea = await f.create()
  const path = ideaPath(idea.id)
  const links = path + '/deliveries'
  const first = await call<IdeaDeliveryResult>(admin, links, post({ issue_id: visible.id }, 1), 201)
  const attach = post({ issue_id: secret.id }, first.version)
  const second = await call<IdeaDeliveryResult>(admin, links, attach, 201)
  assert.deepEqual(await call(reader, path + '/progress'), { mode: 'COUNT', level: 0, percent: null })
  const list = await call<Page<IdeaDelivery>>(reader, links)
  assert.equal(list.data.length, 1)
  assert.ok(!JSON.stringify(list).includes(secret.key))
  assert.equal((await call<IdeaProgress>(admin, path + '/progress')).percent, 0)
  assert.equal((await call<IdeaProgress>(admin, path + '/progress?mode=POINTS')).percent, null)
  await call(admin, '/issues/' + secret.id + '/archive', { method: 'POST', version: secret.version })
  await call(admin, links, attach, 404)
  assert.deepEqual(await call(reader, path + '/progress?mode=POINTS'), {
    mode: 'POINTS',
    level: 0,
    percent: 0,
  })
  await call(admin, '/issues/' + visible.id, { method: 'DELETE', version: visible.version })
  assert.equal((await call<IdeaProgress>(reader, path + '/progress')).percent, null)
  assert.equal((await call<Idea>(reader, path)).version, second.version)
})
