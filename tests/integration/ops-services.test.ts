import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { smoke } from '../fixtures/api.js'
import { rosterFixture } from '../fixtures/ops-services.js'
import { send, put } from '../fixtures/service-sla.js'
import {
  getOpsService,
  listOpsServices,
  opsImpact,
  listOpsResponders,
  opsResponders,
  requireOpsService,
  saveOpsService,
} from '../../packages/domain/src/ops-services.js'

test('S2-01 · циклический граф возвращает каждую вершину один раз и скрывает недоступный промежуточный сервис', async (t) => {
  const f = await rosterFixture(t)
  const root = await f.register('А')
  const hidden = await f.linked([root.id])
  const visible = await f.register('Б', { dependency_ids: [hidden.id] })
  const next = await f.register('В', { dependency_ids: [root.id, visible.id] })
  const other = await f.register('Д')
  const input = f.body('А', { dependency_ids: [next.id, other.id] })
  const edited = await f.run((tx, actor) => saveOpsService(tx, actor, input, root.id, root.version))
  assert.equal(edited.version, 2)
  const all = await f.run((tx, actor) => opsImpact(tx, actor, f.secret, root.id, {}))
  assert.deepEqual(new Set(all.data.map((row) => row.id)), new Set([root.id, hidden.id, visible.id, next.id]))
  assert.equal(all.data.length, 4)
  const page = (cursor?: string) =>
    f.run((tx, actor) => opsImpact(tx, actor, f.secret, root.id, { limit: 2, cursor }), smoke.ivan)
  const first = await page()
  assert.equal(first.has_more, true)
  const last = await page(first.next_cursor!)
  assert.equal(last.has_more, false)
  const result = first.data.concat(last.data)
  assert.deepEqual(new Set(result.map((row) => row.id)), new Set([root.id, visible.id, next.id]))
  assert.equal(JSON.stringify(result).includes(hidden.id), false)
  assert.equal(JSON.stringify(result).includes(hidden.name), false)
  await assert.rejects(
    f.run((tx, actor) => getOpsService(tx, actor, hidden.id), smoke.ivan),
    { code: 'NOT_FOUND' },
  )
  await assert.rejects(
    f.run((tx, actor) => opsImpact(tx, actor, f.secret, hidden.id, {}), smoke.ivan),
    { code: 'NOT_FOUND' },
  )
  const list = await f.run((tx, actor) => listOpsServices(tx, actor, f.secret, {}), smoke.ivan)
  assert.equal(list.data.length, 4)
  assert.equal(list.can_manage, false)
  assert.ok(list.data.every((s) => !s.can_manage && s.can_respond))
  assert.ok(!JSON.stringify(list).includes(hidden.id))
  const own = await f.run((tx, actor) => listOpsServices(tx, actor, f.secret, { project_id: f.project_id }))
  assert.ok(own.can_manage)
  assert.equal(own.data.length, 4)
  await send(
    f.admin,
    f.members,
    put(
      {
        members: [
          { user_id: smoke.anna, role: 'project_admin' },
          { user_id: smoke.ivan, role: 'project_admin' },
          { user_id: smoke.owner, role: 'member' },
        ],
      },
      f.service.version,
    ),
  )
  const revised = await f.run(
    (tx, actor) => saveOpsService(tx, actor, f.body('Б1'), visible.id, visible.version),
    smoke.ivan,
  )
  assert.deepEqual(revised.dependency_ids, [])
  const direct = await f.run((tx, actor) => getOpsService(tx, actor, visible.id))
  assert.deepEqual(direct.dependency_ids, [hidden.id])
})

test('S2-01 · право отвечать не следует из роли администратора, дежурные выбираются по явному гранту', async (t) => {
  const f = await rosterFixture(t)
  const service = await f.register('А')
  const initial = await f.run((tx, actor) => opsResponders(tx, actor, f.project_id))
  assert.equal(initial.length, 3)
  const page = (cursor?: string) =>
    f.run((tx, actor) =>
      listOpsResponders(tx, actor, f.secret, { project_id: f.project_id, limit: 2, cursor }),
    )
  const first = await page()
  const last = await page(first.next_cursor!)
  assert.deepEqual(first.data.concat(last.data), initial)
  await f.run((tx, actor) => requireOpsService(tx, actor, service.id, 'respond'))
  await f.permit([smoke.ivan], 2)
  const item = await f.run((tx, actor) => getOpsService(tx, actor, service.id))
  assert.equal(item.can_respond, false)
  assert.equal(item.can_manage, true)
  await assert.rejects(
    f.run((tx, actor) => requireOpsService(tx, actor, service.id, 'respond')),
    { code: 'FORBIDDEN' },
  )
  await assert.rejects(
    f.run((tx, actor) => saveOpsService(tx, actor, f.body('Б'))),
    { code: 'VALIDATION_ERROR' },
  )
  const people = await f.run((tx, actor) => opsResponders(tx, actor, f.project_id))
  assert.deepEqual(
    people.map((person) => person.id),
    [smoke.ivan],
  )
  await assert.rejects(page(first.next_cursor!), { code: 'CURSOR_INVALID' })
})

test('S2-01 · проверка ссылок, прав, дубликата имени и устаревшей версии предшествует замене данных', async (t) => {
  const f = await rosterFixture(t)
  const original = await f.register('Биллинг')
  const edit = (overrides: Parameters<typeof f.body>[1], version = 1) =>
    f.run((tx, actor) => saveOpsService(tx, actor, f.body('Связь', overrides), original.id, version))
  await assert.rejects(edit({ dependency_ids: [original.id.toUpperCase()] }), { code: 'VALIDATION_ERROR' })
  await assert.rejects(edit({ dependency_ids: [randomUUID()] }), { code: 'VALIDATION_ERROR' })
  await assert.rejects(edit({ team_id: randomUUID() }), { code: 'VALIDATION_ERROR' })
  await assert.rejects(edit({ escalation: { ...original.escalation, backup_id: randomUUID() } }), {
    code: 'VALIDATION_ERROR',
  })
  await assert.rejects(edit({}, 4), { code: 'STALE_VERSION' })
  await assert.rejects(f.register('биллинг'), { code: 'CONFLICT' })
  await assert.rejects(
    f.run((tx, actor) => saveOpsService(tx, actor, f.body('Доступ')), smoke.ivan),
    { code: 'FORBIDDEN' },
  )
  await assert.rejects(
    f.run((tx, actor) => saveOpsService(tx, actor, f.body('Доступ'), randomUUID(), 1)),
    { code: 'NOT_FOUND' },
  )
  await assert.rejects(
    f.run((tx, actor) => getOpsService(tx, actor, randomUUID())),
    { code: 'NOT_FOUND' },
  )
  const unchanged = await f.run((tx, actor) => getOpsService(tx, actor, original.id))
  assert.deepEqual(unchanged, original)
})
