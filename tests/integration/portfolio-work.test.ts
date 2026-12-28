import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Plan, Scenario } from '../../packages/contracts/src/plans.js'
import type { WorkAnalysis } from '../../packages/contracts/src/portfolio-work.js'
import { smoke } from '../fixtures/api.js'
import { post, patch, call } from '../fixtures/service-wire.js'
import { season } from '../fixtures/portfolio.js'
import { workFixture, inspect } from '../fixtures/portfolio-work.js'

test('S4-06 W5-04: разбор и предварительный просмотр без записи, Jira и Azure DevOps с одинаковым ID, переходы и команда в P3', async (t) => {
  const f = await workFixture(t)
  const { anna, first, second, info, counts, issue, preview, apply } = f
  const before = await counts()
  const check = await call<WorkAnalysis>(anna, inspect, post(f.jira))
  assert.deepEqual(check.teams, ['Delivery', 'Payments'])
  assert.deepEqual(check.statuses, ['Active', 'Closed'])
  assert.ok(check.target_teams.some((t) => t.id === first.id))
  const a = await preview()
  const b = await preview(f.other)
  assert.equal(a.pending, 2, JSON.stringify(a.data))
  assert.equal(b.pending, 1, JSON.stringify(b.data))
  assert.deepEqual(await counts(), before)
  assert.equal(a.data[0]?.preview?.after.team_id, first.id)
  assert.equal(a.data[0]?.preview?.after.status_id, f.status('DOING'))
  assert.equal(a.data[1]?.preview?.after.status_id, f.status('DONE'))
  assert.ok(Array.isArray(a.data[1]?.preview?.after.transition_path))
  const x = await apply(a)
  const y = await apply(b)
  assert.equal(x.succeeded, 2, JSON.stringify(x.data))
  assert.equal(y.succeeded, 1, JSON.stringify(y.data))
  const ids = [...x.data, ...y.data].map((r) => r.issue_id!)
  assert.equal(new Set(ids).size, 3)
  const [active, done, open] = await Promise.all(ids.map(issue))
  assert.equal(active!.status.code, 'DOING')
  assert.equal(done!.status.category, 'DONE')
  assert.ok(done!.resolution_id)
  assert.equal(open!.status.code, 'TODO')
  assert.equal(open!.points, 8)
  assert.equal(open!.start_date, '2027-01-05')
  assert.equal(open!.due_date, '2027-01-24')
  const after = await counts()
  assert.equal(after.issues, before.issues + 3)
  assert.equal(after.mappings, 3)
  assert.equal(after.work, 3)
  assert.equal((await counts(smoke.south)).work, 0)
  const repeated = await apply(await preview())
  assert.deepEqual(
    repeated.data.map((r) => r.issue_id),
    ids.slice(0, 2),
  )
  assert.equal((await apply(await preview(f.other))).data[0]?.issue_id, open!.id)
  assert.deepEqual(await counts(), after)
  const plan = await call<Plan>(
    anna,
    '/plans',
    post({
      ...season,
      name: 'Объединённый план',
      timezone: 'Europe/Moscow',
      sources: [{ source_type: 'PROJECT', source_id: info.id }],
    }),
    201,
  )
  const scenario = await call<Scenario>(anna, '/scenarios/' + plan.scenarios[0]!.id)
  assert.deepEqual(
    ids.map((id) => scenario.issues.find((e) => e.issue_id === id)?.team_id),
    [first.id, second.id, second.id],
  )
})

test('S4-06: явное обновление по стабильному ID Jira и защита ручной правки после просмотра', async (t) => {
  const f = await workFixture(t)
  const result = await f.apply(await f.preview())
  assert.equal(result.succeeded, 2, JSON.stringify(result.data))
  const id = result.data[0]!.issue_id!
  const initial = await f.issue(id)
  const file = f.jira.file.replace('DEL-31', 'MOVED-10').replace('Доставка ко времени', 'Экспресс-доставка')
  const keep = await f.preview({ ...f.input, file })
  assert.equal(keep.data[0]?.issue_id, id)
  assert.equal(keep.data[0]?.preview?.after.work_action, 'KEEP')
  await f.apply(keep)
  assert.equal((await f.issue(id)).version, initial.version)
  const update = {
    ...f.input,
    file,
    update_existing: true,
    teams: [{ external: 'Delivery', target_id: f.second.id }, f.input.teams[1]!],
  }
  const plan = await f.preview(update)
  assert.equal(plan.data[0]?.preview?.before.summary, initial.summary)
  assert.equal(plan.data[0]?.preview?.after.summary, 'Экспресс-доставка')
  assert.equal(plan.data[0]?.preview?.before.team_id, f.first.id)
  assert.equal(plan.data[0]?.preview?.after.team_id, f.second.id)
  await call(f.anna, '/issues/' + id, patch({ summary: 'Локальная версия' }, initial.version))
  const rejected = await f.apply(plan)
  assert.equal(rejected.data[0]?.error_code, 'STALE_VERSION')
  assert.equal((await f.issue(id)).summary, 'Локальная версия')
  const fresh = await f.apply(await f.preview(update))
  assert.equal(fresh.data[0]!.issue_id, id)
  assert.equal((await f.issue(id)).summary, 'Экспресс-доставка')
  assert.equal((await f.counts()).work, 2)
})

test('S4-06 W5-02: изменение только команды не перезаписывает устаревшее сопоставление и делает старый снимок P3 устаревшим', async (t) => {
  const f = await workFixture(t)
  const first = await f.apply(await f.preview(f.other))
  const id = first.data[0]!.issue_id!
  const old = await f.issue(id)
  const plan = await call<Plan>(
    f.anna,
    '/plans',
    post({
      ...season,
      name: 'Распределение',
      timezone: 'UTC',
      sources: [{ source_type: 'PROJECT', source_id: f.info.id }],
    }),
    201,
  )
  const scenario = async () =>
    (await call<Scenario>(f.anna, '/scenarios/' + plan.scenarios[0]!.id)).issues.find(
      (i) => i.issue_id === id,
    )!
  assert.equal((await scenario()).team_id, f.second.id)
  assert.equal((await scenario()).stale, false)
  const keep = await f.preview({ ...f.other, update_existing: true })
  const change = await f.preview({
    ...f.other,
    update_existing: true,
    teams: [{ ...f.other.teams[0]!, target_id: f.first.id }],
  })
  assert.equal((await f.apply(change)).succeeded, 1)
  assert.equal((await f.issue(id)).version, old.version)
  assert.equal((await f.apply(keep)).data[0]!.error_code, 'WORKFLOW_CHANGED')
  const stale = await scenario()
  assert.equal(stale.stale, true)
  assert.equal(stale.team_id, f.second.id)
  assert.equal(stale.current_values.team_id, f.first.id)
  const current = await f.preview(f.other)
  assert.equal(current.data[0]?.preview?.before.team_id, f.first.id)
})
