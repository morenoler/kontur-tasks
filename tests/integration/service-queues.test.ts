import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { smoke } from '../fixtures/api.js'
import { slaFixture, send, project, queues, settings, post, put } from '../fixtures/service-sla.js'
import { withTenant } from '../../packages/db/src/index.js'
import { listQueueRequests, queryQueueSelection } from '../../packages/domain/src/service-queues.js'
import { queueSorts } from '../../packages/contracts/src/service-queue-options.js'
import type {
  QueueList,
  QueueRequests,
  ServiceQueue,
  SlaSettings,
} from '../../packages/contracts/src/service-queues.js'
const remove = (version: number) => ({ method: 'DELETE' as const, version })
test('S1-05: базовая очередь создаётся вместе с проектом, дерево не допускает циклов и ссылок в другой проект', async (t) => {
  const { admin, agent, viewer, create, input, list, addition } = await project(t)
  const initial = await send<QueueList>(agent, list)
  assert.equal(initial.can_manage, false)
  assert.equal(initial.data.length, 1)
  const base = initial.data[0]!
  assert.equal(base.is_default, true)
  assert.equal(base.count, 0)
  assert.equal(base.name, 'Все обращения')
  const main = queues + '/' + base.id
  await send(admin, main, put(input, 1), 422)
  await send(admin, main, remove(1), 409)
  await send(agent, queues, post(input), 403)
  await send(viewer, list, undefined, 403)
  await send(viewer, main + '/requests', undefined, 403)
  const root = await addition()
  await send(admin, queues, post(input), 409)
  await send(admin, queues, post({ ...input, name: 'Ошибка', jql: 'assignee =' }), 422)
  await send(admin, queues, post({ ...input, name: 'Повтор столбца', columns: ['key', 'key'] }), 422)
  await send(
    admin,
    queues,
    post({ ...input, name: 'Ошибка интервала', sla: { remaining_min: 1, remaining_max: -1 } }),
    422,
  )
  const child = await addition({
    name: 'Истекает срок',
    position: 2,
    parent_id: root.id,
    sla: { metric: 'RESOLUTION', state: 'RUNNING', remaining_max: 300 },
  })
  const parentPath = queues + '/' + root.id,
    childPath = queues + '/' + child.id
  await send(admin, parentPath, put({ ...input, parent_id: child.id }, 1), 422)
  await send(admin, parentPath, put({ ...input, parent_id: root.id }, 1), 422)
  await send(admin, parentPath, remove(1), 409)
  await send(admin, parentPath, put({ ...input, parent_id: randomUUID() }, 1), 422)
  const other = await create('OTHER')
  const foreign = await addition({ name: 'Другая', project_id: other.id })
  await send(admin, parentPath, put({ ...input, parent_id: foreign.id }, 1), 422)
  await send(admin, parentPath, put({ ...input, project_id: other.id }, 1), 404)
  await send(admin, parentPath, put(input, 2), 412)
  const updated = await send<ServiceQueue>(admin, parentPath, put({ ...input, position: 4 }, 1))
  assert.equal(updated.version, 2)
  const all = await send<QueueList>(admin, list)
  assert.equal(all.can_manage, true)
  assert.deepEqual(
    all.data.map((q) => q.id),
    [base.id, child.id, root.id],
  )
  const part = await send<QueueList>(admin, list + '&limit=2')
  assert.ok(part.has_more)
  const rest = await send<QueueList>(admin, list + '&limit=2&cursor=' + part.next_cursor)
  assert.deepEqual(rest.data, [updated])
  await send(agent, list + '&limit=2&cursor=' + part.next_cursor, undefined, 409)
  const deletion = { ...remove(1), key: randomUUID() }
  await send(admin, childPath, deletion, 204)
  await send(admin, childPath, deletion, 204)
  await send(admin, childPath + '/requests', undefined, 404)
  await send(admin, parentPath, remove(2), 204)
  assert.equal((await send<QueueList>(agent, list)).data.length, 1)
})

test('S1-05: пустые очереди поддерживают поиск и все порядки, снятие роли блокирует повтор команды и чтение', async (t) => {
  const { admin, agent, service, members, list, addition } = await project(t)
  const queue = await addition({ jql: 'priority = HIGH', name: 'Высокий приоритет' })
  const path = queues + '/' + queue.id + '/requests'
  for (const sort of queueSorts) {
    const result = await send<QueueRequests>(
      agent,
      path + '?q=' + encodeURIComponent('%_Тест') + '&direction=desc&sort=' + sort,
    )
    assert.deepEqual(result, { data: [], has_more: false, next_cursor: null, total: 0 })
  }
  await send(
    admin,
    members,
    put({ members: [{ user_id: smoke.anna, role: 'project_admin' }] }, service.version),
  )
  await send(agent, path, undefined, 404)
  await send(agent, list, undefined, 404)
})

test('S1-06: заданные по умолчанию сроки и публикация редакции доступны администратору, конкурирующая запись отклоняется', async (t) => {
  const { db, admin, agent, service, sla } = await project(t)
  await send(agent, sla, undefined, 403)
  const { version, ...original } = await send<SlaSettings>(admin, sla)
  assert.equal(version, 1)
  assert.equal(original.calendars[0]!.week.length, 7)
  const waiting = service.statuses.find((item) => item.code === 'WAITING_CUSTOMER')!
  assert.deepEqual(
    original.policies.map((rule) => rule.pause_status_ids),
    [[], [waiting.id]],
  )
  await send(agent, settings, put(original, 1), 403)
  const shorter = {
    ...original,
    policies: original.policies.map((rule) => ({ ...rule, target_seconds: 7200 })),
  }
  const changed = await send<SlaSettings>(admin, settings, put(shorter, 1))
  assert.equal(changed.version, 2)
  await send(admin, settings, put(original, 1), 412)
  const bad = {
    ...original,
    policies: [original.policies[0], { ...original.policies[1], when: { channel: 'CHAT' } }],
  }
  await send(admin, settings, put(bad, 2), 422)
  const edits = await Promise.all([
    admin.send(settings, put(original, 2)),
    admin.send(settings, put(shorter, 2)),
  ])
  assert.deepEqual(edits.map((response) => response.statusCode).sort(), [200, 412])
  await withTenant(db, smoke.north, async (tx) => {
    assert.equal((await tx.selectFrom('service_calendars').select('id').execute()).length, 2)
    assert.equal((await tx.selectFrom('sla_policies').select('id').execute()).length, 4)
  })
})

test('S1-05 AC-S1-01: выдача и счётчики меняются после назначения и ограничения доступа, без дублирования задачи', async (t) => {
  const f = await slaFixture(t)
  const unassigned = await f.addition()
  const high = await f.addition({ name: 'Срочные', jql: 'priority = HIGH', position: 2 })
  const only = await f.ticket(new Date(), 'Заявка на доступ', 'HIGH')
  const hidden = await f.ticket(new Date(), 'Закрытая группа', 'HIGH')
  const path = (id: string) => queues + '/' + id + '/requests'
  const items = (id: string, query = '') => send<QueueRequests>(f.agent, path(id) + query)
  const before = await items(unassigned.id)
  assert.equal(before.total, 2)
  assert.equal(before.data[0]?.cycles.length, 2)
  assert.equal((await items(high.id)).total, 2)
  const patch = (id: string, body: unknown) =>
    send(f.admin, '/issues/' + id, { method: 'PATCH', version: 1, body })
  await patch(only.issue_id, { assignee_id: smoke.ivan })
  assert.deepEqual(
    (await items(unassigned.id)).data.map((r) => r.id),
    [hidden.id],
  )
  assert.equal((await items(high.id)).total, 2)
  assert.equal((await items(high.id, '?q=' + encodeURIComponent('зАявКа'))).data[0]!.assignee?.id, smoke.ivan)
  assert.equal((await items(high.id, '?q=' + only.key)).total, 1)
  assert.equal((await items(high.id, '?q=%25')).total, 0)
  const first = await items(high.id, '?sort=created&limit=1')
  assert.equal(first.has_more, true)
  const second = await items(high.id, '?sort=created&limit=1&cursor=' + first.next_cursor)
  assert.equal(second.has_more, false)
  assert.notEqual(first.data[0]!.id, second.data[0]!.id)
  const level = await send<{ id: string }>(
    f.admin,
    '/projects/' + f.service.id + '/security-levels',
    post({ name: 'Доступ только администратору', members: [{ role: 'project_admin' }] }),
    201,
  )
  await patch(hidden.issue_id, { security_level_id: level.id })
  const list = await send<QueueList>(f.agent, f.list)
  assert.deepEqual(
    list.data.map((q) => q.count),
    [1, 0, 1],
  )
  assert.equal((await items(high.id, '?q=' + hidden.key)).total, 0)
  assert.equal((await items(high.id)).total, 1)
  assert.equal((await send<QueueRequests>(f.admin, path(high.id))).total, 2)
  await send(f.agent, '/service/requests/' + hidden.id + '/sla', undefined, 404)
  await send(f.agent, path(high.id) + '?sort=created&limit=1&cursor=' + first.next_cursor, undefined, 409)
  assert.deepEqual(await f.act((tx, actor) => queryQueueSelection(tx, actor, high.id)), [only.id])
})

test('S1-05: часы меняют порядок и условия по метрике без запуска таймера, завершённые и приостановленные идут последними', async (t) => {
  const f = await slaFixture(t)
  const now = new Date('2026-04-15T12:00:00Z')
  const earlier = (hours: number) => new Date(now.getTime() - hours * 3600_000)
  const late = await f.ticket(earlier(5))
  const soon = await f.ticket(earlier(3))
  const later = await f.ticket(earlier(1))
  const paused = await f.ticket(earlier(1))
  const completed = await f.ticket(earlier(1))
  const all = await f.addition({ name: 'Все клиенты', jql: '' })
  const coming = await f.addition({
    name: 'До часа',
    jql: '',
    sla: { metric: 'FIRST_RESPONSE', state: 'RUNNING', remaining_min: 0, remaining_max: 3600 },
  })
  const overdue = await f.addition({ name: 'Просроченные', jql: '', sla: { state: 'BREACHED' } })
  const waiting = await f.addition({ name: 'Ждём', jql: '', sla: { metric: 'RESOLUTION', state: 'PAUSED' } })
  const noTime = await f.addition({ name: 'Отрицательный остаток', jql: '', sla: { remaining_max: -1 } })
  t.mock.timers.enable({ apis: ['Date'], now: now.getTime() })
  await f.comment(paused.issue_id)
  await f.status(paused.issue_id, 'WAITING_CUSTOMER')
  await f.comment(completed.issue_id)
  await f.status(completed.issue_id, 'RESOLVED')
  const ids = (queue: ServiceQueue, at = now) =>
    f.act((tx, actor) => queryQueueSelection(tx, actor, queue.id, at))
  const selected = await f.act((tx, actor) =>
    listQueueRequests(tx, actor, f.config.SESSION_SECRET, all.id, {}, now),
  )
  assert.deepEqual(
    selected.data.map((r) => r.id),
    [late.id, soon.id, later.id, ...[paused.id, completed.id].sort()],
  )
  assert.equal(selected.data[0]!.cycles[0]!.remaining_seconds, -3600)
  assert.deepEqual(await ids(coming), [soon.id])
  assert.deepEqual(await ids(overdue), [late.id])
  assert.deepEqual(await ids(waiting), [paused.id])
  assert.deepEqual(await ids(noTime), [late.id])
  const future = new Date(now.getTime() + 3601_000)
  assert.deepEqual((await ids(overdue, future)).sort(), [late.id, soon.id].sort())
  assert.deepEqual(await ids(coming, future), [])
  assert.equal((await f.events('sla.breached')).length, 0)
})

test('S1-05 S1-06: точечное разрешение настроить проект не даёт агенту право менять SLA или очередь', async (t) => {
  const f = await project(t)
  const projectPath = '/projects/' + f.service.id
  await send(
    f.admin,
    projectPath + '/permission-scheme',
    put(
      {
        bindings: [],
        grants: [{ subject: { user_id: smoke.ivan }, action: 'project.configure', effect: 'ALLOW' }],
      },
      1,
    ),
  )
  assert.ok(
    (await send<{ permissions: string[] }>(f.agent, projectPath)).permissions.includes('project.configure'),
  )
  assert.equal((await send<QueueList>(f.agent, f.list)).can_manage, false)
  await send(f.agent, f.sla, undefined, 403)
  await send(f.agent, queues, post(f.input), 403)
  const { version, ...config } = await send<SlaSettings>(f.admin, f.sla)
  await send(f.agent, settings, put(config, version), 403)
})
