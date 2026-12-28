import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type {
  OpsService,
  OpsServiceList,
  OpsImpact,
  OnCallShift,
  OnCallShifts,
  OnCallDuty,
} from '../../packages/contracts/src/ops-services.js'
import { smoke } from '../fixtures/api.js'
import { rosterFixture, shift, at, services } from '../fixtures/ops-services.js'
import { send, put, post } from '../fixtures/service-sla.js'

test('S2-01 · HTTP реестра, открытого графа и кандидатов поддерживает курсоры, идемпотентность и проверку версии', async (t) => {
  const f = await rosterFixture(t)
  const command = { ...post(f.body('Заказы')), key: randomUUID() }
  const first = await send<OpsService>(f.admin, services, command, 201)
  assert.deepEqual(await send(f.admin, services, command, 201), first)
  assert.equal(first.can_manage, true)
  const linked = await send<OpsService>(
    f.admin,
    services,
    post(f.body('Доставка', { dependency_ids: [first.id] })),
    201,
  )
  const path = services + '/' + first.id
  const query = '?project_id=' + f.project_id
  const registry = await send<OpsServiceList>(f.admin, services + query)
  assert.equal(registry.data.length, 2)
  const detail = await send<OpsService>(f.agent, path)
  assert.equal(detail.can_manage, false)
  assert.equal(detail.can_respond, true)
  const impact = await send<OpsImpact>(f.agent, path + '/impact')
  assert.deepEqual(new Set(impact.data.map((row) => row.id)), new Set([first.id, linked.id]))
  const responders = await send<{ data: { id: string }[] }>(
    f.agent,
    '/ops/responders' + query + '&team_id=' + f.team.id,
  )
  assert.equal(responders.data.length, 3)
  await send(f.agent, services, command, 403)
  await send(f.agent, path, put(f.body('Платежи'), first.version), 403)
  await send(f.admin, path, { method: 'PUT', body: command.body }, 428)
  await send(f.admin, path, put(f.body('Платежи'), 2), 412)
  const revised = await send<OpsService>(f.admin, path, put(f.body('Платежи'), first.version))
  assert.equal(revised.version, 2)
  assert.equal(revised.name, 'Платежи')
  await send(f.admin, services, post(f.body('ПЛАТЕЖИ')), 409)
  await send(
    f.admin,
    services,
    post(f.body('Ошибка', { dependency_ids: [first.id, first.id.toUpperCase()] })),
    422,
  )
  await send(
    f.admin,
    services,
    post(f.body('Ошибка', { escalation: { ...first.escalation, owner_after_seconds: 299 } })),
    422,
  )
  await send(f.admin, services, post(f.body('Ошибка', { project_id: randomUUID() })), 404)
  await send(f.admin, path + '/impact?cursor=unknown', undefined, 409)
  await send(f.admin, '/organization/features', put({ profile: 'CORE' }, 1))
  for (const request of [
    services,
    path,
    path + '/impact',
    '/ops/responders' + query,
    path + '/duty',
    path + '/shifts',
  ]) {
    await send(f.admin, request, undefined, 403)
  }
  await send(f.admin, services, command, 403)
})

test('S2-03 · HTTP смен отклоняет конфликт, сохраняет часовую зону и не позволяет повторно изменить удалённую смену', async (t) => {
  const f = await rosterFixture(t)
  const current = await f.register('Оформление')
  const path = services + '/' + current.id,
    url = path + '/shifts'
  const initial = shift(smoke.owner, 60, 120, true)
  const command = { ...post({ ...initial, start_at: '2027-01-11T12:01:00+03:00' }), key: randomUUID() }
  const saved = await send<OnCallShift>(f.admin, url, command, 201)
  assert.equal(saved.start_at, initial.start_at)
  assert.equal(saved.time_zone, 'Europe/Moscow')
  assert.deepEqual(await send(f.admin, url, command, 201), saved)
  await send(f.admin, url, post(shift(smoke.ivan, 119, 150, true)), 409)
  await send(f.agent, url, post(shift(smoke.ivan, 120, 150, true)), 403)
  const item = url + '/' + saved.id
  const updated = await send<OnCallShift>(f.admin, item, put(shift(smoke.ivan, 60, 120, true), 1))
  assert.equal(updated.version, 2)
  const schedule = await send<OnCallShifts>(
    f.agent,
    url + '?from=' + at().toISOString() + '&to=' + at(120).toISOString(),
  )
  assert.equal(schedule.can_manage, false)
  assert.deepEqual(schedule.data, [updated])
  const duty = await send<OnCallDuty>(f.agent, path + '/duty?at=' + at(60).toISOString())
  assert.equal(duty.responder?.id, smoke.ivan)
  assert.deepEqual(duty.shift, updated)
  await send(f.admin, item, { method: 'DELETE', version: 1 }, 412)
  const deletion = { method: 'DELETE' as const, version: 2, key: randomUUID() }
  await send(f.admin, item, deletion, 204)
  await send(f.admin, item, deletion, 204)
  await send(f.admin, item, put(initial, 2), 404)
  assert.deepEqual((await send<OnCallShifts>(f.admin, url)).data, [])
  assert.equal((await send<OnCallDuty>(f.agent, path + '/duty')).fallback, true)
})
