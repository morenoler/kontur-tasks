import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Page } from '../../packages/contracts/src/client.js'
import type {
  Baseline,
  AnswerRecord,
  Program,
  PortfolioReceipt,
  IncrementCard,
} from '../../packages/contracts/src/portfolio-model.js'
import type { Goal } from '../../packages/contracts/src/goals.js'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import { call, post, put } from '../fixtures/service-wire.js'
import { finish } from '../fixtures/sprints.js'
import { smoke } from '../fixtures/api.js'
import {
  portfolioFixture,
  programs,
  periods,
  programPath,
  periodPath,
  getPeriod,
  respond,
  season,
  grantPlan,
  planGrant,
} from '../fixtures/portfolio.js'

test('S4-06 B1-03: скрытые эпики и предшественники не обнаруживаются через признаки блокировки, исходный план и журнал ответов', async (t) => {
  const f = await portfolioFixture(t, true)
  const { anna, ivan, a, b, aTeam, bTeam, dependency } = f
  const period = await f.create()
  const path = periodPath(period.id)
  await respond(anna, period.id, aTeam.id, 1, 'CONFIRMED', 'Закрытые данные курьера')
  await respond(ivan, period.id, bTeam.id)
  const owner = await getPeriod(anna, period.id)
  const current = await getPeriod(ivan, period.id)
  assert.deepEqual(
    current.epics.map((row) => row.issue_id),
    [b.id],
  )
  assert.equal(current.epics[0]?.blocked, false)
  assert.deepEqual(current.epics[0]?.blockers, [])
  assert.equal(current.commitments.length, 1)
  const before = owner.epics.find((row) => row.issue_id === b.id)!
  assert.equal(before.blocked, true)
  assert.deepEqual(
    before.blockers.map((item) => item.id),
    [dependency.id],
  )
  const history = await call<Page<Baseline>>(ivan, path + '/baselines')
  const answers = await call<Page<AnswerRecord>>(ivan, path + '/answers')
  assert.deepEqual(
    history.data[0]?.epics.map((row) => row.issue_id),
    [b.id],
  )
  assert.equal(answers.data.length, 1)
  const body = JSON.stringify([history, answers, current])
  for (const value of [
    a.id,
    a.summary,
    dependency.id,
    dependency.summary,
    'Закрытые данные курьера',
    aTeam.id,
  ])
    assert.ok(!body.includes(value), value)
  await call(ivan, path + '/commitments', post({ team_id: aTeam.id, decision: 'CONFIRMED' }, 2), 404)
  await finish(anna, await call<IssueDetail>(anna, '/issues/' + dependency.id))
  assert.equal((await getPeriod(anna, period.id)).epics.find((row) => row.issue_id === b.id)?.blocked, false)
  const foreign = await f.login('pavel@south.test')
  foreign.tenant = smoke.south
  for (const link of [programPath(f.program.id), path, path + '/baselines', path + '/answers'])
    await call(foreign, link, {}, 404)
  await call(foreign, path + '/commitments', post({ team_id: bTeam.id, decision: 'DECLINED' }, 1), 404)
})

test('S4-06: только руководитель с правами на сценарий выбирает период, назначение не даёт доступа к цели или плану', async (t) => {
  const f = await portfolioFixture(t)
  const { anna, ivan, program, programInput, periodInput } = f
  const path = programPath(program.id)
  const body = { program_id: program.id, ...periodInput }
  const role = { name: 'Новые продажи', manager_id: smoke.ivan }
  await call(ivan, programs, post(programInput), 403)
  await call(ivan, path, put(role), 403)
  await call(ivan, periods, post(body), 403)
  await call(anna, path, put({ ...role, manager_id: randomUUID() }), 422)
  const goal = await call<Goal>(
    anna,
    '/goals',
    post({ name: 'Внутренняя инициатива', team_id: f.aTeam.id, ...season }),
    201,
  )
  const own = { ...programInput, goal_id: goal.id }
  await call(anna, programs, post({ ...own, manager_id: smoke.ivan }), 422)
  const second = await call<PortfolioReceipt>(anna, programs, post(own), 201)
  await call(ivan, programPath(second.id), {}, 404)
  const first = await call<Page<Program>>(anna, programs + '?limit=1')
  const next = await call<Page<Program>>(anna, programs + '?limit=1&cursor=' + first.next_cursor)
  assert.notEqual(first.data[0]?.id, next.data[0]?.id)
  const rename = await call<PortfolioReceipt>(anna, path, put({ ...role, manager_id: smoke.anna }))
  await call(anna, path, put(role), 412)
  const update = put(role, rename.version)
  const result = await call<PortfolioReceipt>(anna, path, update)
  assert.deepEqual(await call(anna, path, update), result)
  const managed = await call<Program>(ivan, path)
  assert.equal(managed.manager.id, smoke.ivan)
  assert.equal(managed.can_manage, true)
  assert.equal(managed.can_edit, false)
  await call(anna, periods, post(body), 403)
  await call(ivan, periods, post(body), 403)
  await grantPlan(anna, [planGrant(smoke.anna), planGrant(smoke.ivan)], 2)
  const create = post(body)
  const period = await call<PortfolioReceipt>(ivan, periods, create, 201)
  assert.equal((await getPeriod(ivan, period.id)).can_manage, true)
  const created = await call<PortfolioReceipt>(
    ivan,
    periods,
    post({ ...body, name: 'Отдельно', epic_ids: [f.b.id] }),
    201,
  )
  const list = periods + '?program_id=' + program.id + '&limit=1'
  const page = await call<Page<IncrementCard>>(ivan, list)
  const more = await call<Page<IncrementCard>>(ivan, list + '&cursor=' + page.next_cursor)
  assert.deepEqual([page.data[0]?.id, more.data[0]?.id].sort(), [period.id, created.id].sort())
  await grantPlan(anna, [planGrant(smoke.anna)], 3)
  await call(ivan, periods, create, 403)
  await call(ivan, periodPath(period.id), put(periodInput), 403)
  assert.equal((await getPeriod(ivan, period.id)).can_manage, false)
})

test('S4-06 AC-S4-04: новый состав, возврат команды и исключение эпика запрашивают решение заново, переименование не меняет состав', async (t) => {
  const f = await portfolioFixture(t)
  const { anna, ivan, a, b, c, aTeam, bTeam, selected, periodInput } = f
  const period = await f.create()
  const base = periodPath(period.id)
  const load = () => getPeriod(anna, period.id)
  await respond(anna, period.id, aTeam.id)
  await respond(ivan, period.id, bTeam.id)
  const before = await load()
  const rename = { ...periodInput, name: 'Расширение', epic_ids: [b.id, a.id] }
  const named = await call<PortfolioReceipt>(anna, base, put(rename, before.version))
  const current = await load()
  assert.deepEqual(current.commitments, before.commitments)
  assert.equal(current.baseline_no, 1)
  await call(anna, base, put({ ...rename, epic_ids: [a.id, c.id, b.id] }, named.version))
  const larger = await load()
  const first = larger.commitments.find((item) => item.team.id === aTeam.id)!
  assert.equal(first.state, 'PENDING')
  assert.deepEqual(first.epic_ids, [a.id, c.id].sort())
  const other = larger.commitments.find((item) => item.team.id === bTeam.id)!
  assert.equal(other.state, 'CONFIRMED')
  await respond(anna, period.id, aTeam.id, first.version)
  const removed = await f.adjust([{ issue_id: b.id, included: false }], selected.version)
  const omitted = await load()
  assert.deepEqual(
    omitted.commitments.map((item) => item.team.id),
    [aTeam.id],
  )
  assert.equal(omitted.commitments[0]?.state, 'CONFIRMED')
  await call(
    ivan,
    base + '/commitments',
    post({ team_id: bTeam.id, decision: 'CONFIRMED' }, other.version),
    404,
  )
  const back = await f.adjust([{ issue_id: b.id, included: true }], removed.version)
  const again = await load()
  const pending = again.commitments.find((item) => item.team.id === bTeam.id)!
  assert.equal(pending.state, 'PENDING')
  assert.ok(pending.version > other.version)
  await call(
    ivan,
    base + '/commitments',
    post({ team_id: bTeam.id, decision: 'CONFIRMED' }, other.version),
    412,
  )
  const shortened = await call<PortfolioReceipt>(
    anna,
    base,
    put({ ...periodInput, end_date: '2027-01-03', scenario_version: back.version }, again.version),
  )
  const short = await load()
  assert.ok(short.commitments.every((item) => item.state === 'PENDING'))
  assert.ok(short.epics.every((item) => !item.ready))
  await call(
    anna,
    base + '/commitments',
    post(
      { team_id: aTeam.id, decision: 'CONFIRMED' },
      short.commitments.find((item) => item.team.id === aTeam.id)!.version,
    ),
    422,
  )
  await call(anna, base, put({ ...periodInput, scenario_version: back.version }, shortened.version))
  const fresh = await load()
  assert.ok(fresh.epics.every((epic) => epic.ready))
  const reassigned = await f.adjust([{ issue_id: a.id, team_id: bTeam.id }], back.version)
  const newOwner = await load()
  assert.equal(newOwner.scenario_version, reassigned.version)
  assert.equal(newOwner.commitments.length, 1)
  assert.deepEqual(newOwner.commitments[0]?.epic_ids, [a.id, b.id].sort())
})

test('S4-06: чужой сценарий, неизвестный эпик, незаданная команда, версии и границы периода проверяются до сохранения', async (t) => {
  const f = await portfolioFixture(t)
  const input = { ...f.periodInput, program_id: f.program.id }
  const submit = (patch: Record<string, unknown>, status: number) =>
    call(f.anna, periods, post({ ...input, ...patch }), status)
  await submit({ scenario_version: 1 }, 412)
  await submit({ scenario_id: randomUUID() }, 404)
  await submit({ epic_ids: [f.dependency.id] }, 404)
  await submit({ epic_ids: [f.a.id, f.a.id] }, 422)
  await submit({ epic_ids: [] }, 422)
  await submit({ start_date: '2026-12-31' }, 422)
  const fresh = await f.adjust(
    [
      { issue_id: f.a.id, team_id: null },
      { issue_id: f.b.id, included: false },
    ],
    f.selected.version,
  )
  await submit({ epic_ids: [f.a.id], scenario_version: fresh.version }, 422)
  await submit({ epic_ids: [f.b.id], scenario_version: fresh.version }, 422)
  await call(f.anna, periodPath(randomUUID()), {}, 404)
  assert.deepEqual(
    (await call<Page<IncrementCard>>(f.anna, periods + '?program_id=' + f.program.id)).data,
    [],
  )
})
