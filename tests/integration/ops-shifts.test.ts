import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { smoke } from '../fixtures/api.js'
import { rosterFixture, shift, at } from '../fixtures/ops-services.js'
import { send, put } from '../fixtures/service-sla.js'
import { saveTeam } from '../../packages/domain/src/teams.js'
import { updateFeatures } from '../../packages/domain/src/features.js'
import { presets } from '../../packages/contracts/src/feature-options.js'
import { listOpsResponders, saveOpsService } from '../../packages/domain/src/ops-services.js'
import {
  saveOnCallShift,
  onCallDuty,
  deleteOnCallShift,
  listOnCallShifts,
} from '../../packages/domain/src/ops-shifts.js'

test('S2-03 · полуинтервалы, приоритет замены, курсор расписания и возврат к владельцу', async (t) => {
  const f = await rosterFixture(t)
  const service = await f.register('Оплата')
  const duty = (seconds: number) =>
    f.run((tx, actor) => onCallDuty(tx, actor, service.id, at(seconds).toISOString()), smoke.ivan)
  assert.equal((await duty(-1)).fallback, true)
  assert.equal((await duty(-1)).responder?.id, smoke.anna)
  const first = await f.run((tx, actor) => saveOnCallShift(tx, actor, service.id, shift(smoke.ivan, 0, 1800)))
  const saved = await f.run((tx, actor) =>
    saveOnCallShift(tx, actor, service.id, shift(smoke.owner, 60, 300, true)),
  )
  const next = await f.run((tx, actor) =>
    saveOnCallShift(tx, actor, service.id, shift(smoke.anna, 300, 600, true)),
  )
  assert.equal((await duty(0)).shift?.id, first.id)
  assert.equal((await duty(59)).responder?.id, smoke.ivan)
  assert.equal((await duty(60)).shift?.id, saved.id)
  assert.equal((await duty(299)).responder?.id, smoke.owner)
  assert.equal((await duty(300)).shift?.id, next.id)
  assert.equal((await duty(600)).shift?.id, first.id)
  assert.equal((await duty(1800)).shift, null)
  const page = (cursor?: string) =>
    f.run(
      (tx, actor) =>
        listOnCallShifts(tx, actor, f.secret, service.id, {
          from: at(300).toISOString(),
          to: at(600).toISOString(),
          limit: 1,
          cursor,
        }),
      smoke.ivan,
    )
  const start = await page()
  assert.equal(start.can_manage, false)
  assert.equal(start.data[0]?.id, first.id)
  const finish = await page(start.next_cursor!)
  assert.equal(finish.data[0]?.id, next.id)
  assert.equal(finish.has_more, false)
  const updated = await f.run((tx, actor) =>
    saveOnCallShift(tx, actor, service.id, shift(smoke.anna, 300, 720, true), next.id, 1),
  )
  assert.equal(updated.version, 2)
  assert.equal((await duty(600)).shift?.id, next.id)
  const remove = (version: number) =>
    f.run((tx, actor) => deleteOnCallShift(tx, actor, service.id, next.id, version))
  await assert.rejects(remove(1), { code: 'STALE_VERSION' })
  await remove(2)
  assert.equal((await duty(600)).shift?.id, first.id)
  await assert.rejects(remove(2), { code: 'NOT_FOUND' })
  await f.run((tx, actor) => saveTeam(tx, actor, { member_ids: [smoke.ivan] }, f.team.id, f.team.version))
  assert.equal((await duty(60)).shift?.id, first.id)
  const redacted = await f.run(
    (tx, actor) => listOnCallShifts(tx, actor, f.secret, service.id, {}),
    smoke.ivan,
  )
  assert.deepEqual(
    redacted.data.map((item) => item.id),
    [first.id],
  )
  const raw = await f.run((tx, actor) => listOnCallShifts(tx, actor, f.secret, service.id, {}))
  assert.equal(raw.data.length, 2)
  await f.permit([smoke.ivan], 2)
  assert.equal((await duty(1800)).responder, null)
})

test('S2-03 · две конкурирующие замены на разных сервисах одной команды дают один успех и один конфликт', async (t) => {
  const f = await rosterFixture(t)
  const one = await f.register('Первый')
  const two = await f.register('Второй')
  const left = shift(smoke.ivan, 0, 1800, true),
    right = shift(smoke.owner, 600, 3600, true)
  const outcomes = await Promise.allSettled([
    f.run((tx, actor) => saveOnCallShift(tx, actor, one.id, left)),
    f.run((tx, actor) => saveOnCallShift(tx, actor, two.id, right)),
  ])
  assert.equal(outcomes.filter((item) => item.status === 'fulfilled').length, 1)
  const conflict = outcomes.find((item) => item.status === 'rejected')
  assert.equal(conflict?.reason.code, 'CONFLICT')
  const a = await f.run((tx, actor) => onCallDuty(tx, actor, one.id, at(700).toISOString()))
  const b = await f.run((tx, actor) => onCallDuty(tx, actor, two.id, at(700).toISOString()))
  assert.deepEqual(a, b)
  assert.ok(a.shift?.override)
})

test('S2-03 · некорректные зоны, периоды, недоступные сотрудники и неавторизованные изменения отклоняются', async (t) => {
  const f = await rosterFixture(t)
  const one = await f.register('Резерв')
  const input = shift(smoke.ivan, 0, 600)
  const add = (overrides: Partial<typeof input>) =>
    f.run((tx, actor) => saveOnCallShift(tx, actor, one.id, { ...input, ...overrides }))
  for (const invalid of [
    { time_zone: 'Mars/Vega' },
    { user_id: randomUUID() },
    { start_at: '2027-02-29T02:11:00Z' },
    { end_at: input.start_at },
  ]) {
    await assert.rejects(add(invalid), { code: 'VALIDATION_ERROR' })
  }
  await assert.rejects(
    f.run((tx, actor) =>
      listOnCallShifts(tx, actor, f.secret, one.id, { from: input.end_at, to: input.start_at }),
    ),
    { code: 'VALIDATION_ERROR' },
  )
  await assert.rejects(
    f.run((tx, actor) => saveOnCallShift(tx, actor, one.id, input), smoke.ivan),
    { code: 'FORBIDDEN' },
  )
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
  const manage = async () =>
    (await f.run((tx, actor) => listOnCallShifts(tx, actor, f.secret, one.id, {}), smoke.ivan)).can_manage
  assert.equal(await manage(), true)
  await f.linked()
  assert.equal(await manage(), false)
  await assert.rejects(
    f.run((tx, actor) => saveOnCallShift(tx, actor, one.id, input), smoke.ivan),
    { code: 'FORBIDDEN' },
  )
  await f.run((tx, actor) => saveTeam(tx, actor, { owner_id: smoke.ivan }, f.team.id, f.team.version))
  assert.equal(await manage(), true)
})

test('S2-03 · выключение целей сохраняет дежурства существующей команды и скрывает постороннюю команду', async (t) => {
  const f = await rosterFixture(t)
  const one = await f.register('Звонки')
  const other = await f.run((tx, actor) => saveTeam(tx, actor, { name: 'Другая', member_ids: [smoke.ivan] }))
  const users = async (team_id: string) =>
    (
      await f.run((tx, actor) =>
        listOpsResponders(tx, actor, f.secret, { project_id: f.project_id, team_id }),
      )
    ).data.map((user) => user.id)
  assert.equal((await users(other.id)).length, 2)
  await f.run((tx, actor) =>
    updateFeatures(tx, actor, { profile: 'CUSTOM', modules: ['SERVICE'], limits: presets.SCALE.limits }, 1),
  )
  assert.deepEqual(await users(other.id), [])
  assert.equal((await users(f.team.id)).length, 3)
  await f.run((tx, actor) => saveOpsService(tx, actor, f.body('Отдел'), one.id, 1))
  await f.run((tx, actor) => saveOnCallShift(tx, actor, one.id, shift(smoke.owner, 0, 600)))
  await assert.rejects(f.register('Голос', { team_id: other.id }), { code: 'FEATURE_DISABLED' })
})
