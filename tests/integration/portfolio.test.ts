import test from 'node:test'
import assert from 'node:assert/strict'
import type { Page } from '../../packages/contracts/src/client.js'
import type {
  Increment,
  IncrementCard,
  Baseline,
  AnswerRecord,
  Program,
  PortfolioReceipt,
} from '../../packages/contracts/src/portfolio-model.js'
import { call, post, put } from '../fixtures/service-wire.js'
import { smoke } from '../fixtures/api.js'
import {
  portfolioFixture,
  programs,
  periods,
  programPath,
  periodPath,
  getPeriod,
  respond,
} from '../fixtures/portfolio.js'

const team = (period: Increment, id: string) => period.commitments.find((r) => r.team.id === id)!
test('S4-06 AC-S4-04: перенос срока в сценарии P3 отзывает подтверждение одной команды, вторая и история сохраняются', async (t) => {
  const f = await portfolioFixture(t)
  const { a, b, aTeam, bTeam, anna, ivan, program, periodInput, selected, adjust } = f
  const summary = await call<Program>(anna, programPath(program.id))
  assert.equal(summary.goal.id, f.goal.id)
  assert.ok(summary.can_edit && summary.can_manage)
  assert.equal(
    (await call<Page<Program>>(ivan, programs + '?goal_id=' + f.goal.id)).data[0]?.can_manage,
    false,
  )
  const save = post({ ...periodInput, program_id: program.id })
  const initial = await call<PortfolioReceipt>(anna, periods, save, 201)
  const base = periodPath(initial.id)
  assert.deepEqual(await call(anna, periods, save, 201), initial)
  const list = await call<Page<IncrementCard>>(anna, periods + '?program_id=' + program.id)
  assert.equal(list.data[0]?.scenario_id, selected.id)
  const load = () => getPeriod(anna, initial.id)
  const early = await load()
  assert.equal(early.epics.length, 2)
  assert.equal(early.commitments.length, 2)
  assert.equal(early.baseline_no, 1)
  assert.ok(team(early, aTeam.id).can_decide && !team(early, bTeam.id).can_decide)
  assert.equal(early.epics.find((row) => row.issue_id === b.id)?.blockers[0]?.id, f.dependency.id)
  await call(anna, base + '/commitments', post({ team_id: bTeam.id, decision: 'CONFIRMED' }, 1), 403)
  const first = post({ team_id: aTeam.id, decision: 'CONFIRMED', note: 'Подтверждаю доставку' }, 1)
  const [signed] = await Promise.all([
    call<PortfolioReceipt>(anna, base + '/commitments', first),
    respond(ivan, initial.id, bTeam.id, 1, 'CONFIRMED', 'Уложимся'),
  ])
  assert.deepEqual(await call(anna, base + '/commitments', first), signed)
  const confirmed = await load()
  assert.ok(confirmed.commitments.every((row) => row.state === 'CONFIRMED'))
  assert.equal(team(confirmed, bTeam.id).decided_by?.id, smoke.ivan)
  const moved = await adjust([{ issue_id: a.id, due_date: '2027-02-10' }], selected.version)
  const updated = await load()
  assert.equal(updated.baseline_no, 2)
  assert.equal(updated.scenario_version, moved.version)
  assert.deepEqual(team(updated, bTeam.id), team(confirmed, bTeam.id))
  const pending = team(updated, aTeam.id)
  assert.equal(pending.state, 'PENDING')
  assert.equal(pending.version, signed.version + 1)
  assert.equal(pending.decided_by, null)
  assert.equal(pending.note, null)
  await call(anna, base + '/commitments', post(first.body, signed.version), 412)
  await respond(anna, initial.id, aTeam.id, pending.version, 'DECLINED', 'Перенесём в феврале')
  const answers = await call<Page<AnswerRecord>>(anna, base + '/answers?limit=1')
  assert.equal(answers.data[0]?.decision, 'DECLINED')
  assert.equal(answers.data[0]?.baseline_no, 2)
  assert.ok(answers.next_cursor)
  const second = await call<Page<AnswerRecord>>(anna, base + '/answers?limit=1&cursor=' + answers.next_cursor)
  assert.equal(second.data[0]?.decision, 'CONFIRMED')
  assert.equal((await call<Page<AnswerRecord>>(anna, base + '/answers')).data.length, 3)
  const history = await call<Page<Baseline>>(anna, base + '/baselines?limit=1')
  assert.equal(history.data[0]?.epics.find((row) => row.issue_id === a.id)?.due_date, '2027-02-10')
  assert.ok(history.next_cursor)
  const original = await call<Page<Baseline>>(anna, base + '/baselines?limit=1&cursor=' + history.next_cursor)
  assert.equal(original.data[0]?.epics.find((row) => row.issue_id === a.id)?.due_date, '2027-01-22')
  const restored = await adjust([{ issue_id: a.id, due_date: '2027-01-22' }], moved.version)
  const result = await load()
  assert.equal(team(result, aTeam.id).state, 'PENDING')
  assert.deepEqual(team(result, bTeam.id), team(confirmed, bTeam.id))
  const unchanged = await adjust([{ issue_id: f.c.id, due_date: '2027-02-20' }], restored.version)
  assert.ok(unchanged.version > restored.version)
  assert.deepEqual(await load(), result)
  await call(anna, base, put({ ...periodInput, scenario_version: unchanged.version }, 1), 412)
})
