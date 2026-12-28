import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import { presets } from '../../packages/contracts/src/feature-options.js'
import { setup, post, patch, project } from '../fixtures/sprints.js'
import { smoke, type Browser } from '../fixtures/api.js'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import type {
  Plan,
  PlanOptions,
  PlanCapacity,
  Scenario,
  ApplyPreview,
  ApplyResult,
  AllocationResult,
} from '../../packages/contracts/src/plans.js'
import { allocationHeader } from '../../packages/contracts/src/plan-options.js'

const put = (body: unknown, version = 1) => ({ ...post(body, version), method: 'PUT' as const })
const path = (id: string) => '/issues/' + id
const scenario = (plan: Plan) => '/scenarios/' + plan.scenarios[0]!.id
const read = (browser: Browser, url: string) => call<Scenario>(browser, url)
const base = {
  name: 'Контур выпуска',
  start_date: '2027-01-01',
  end_date: '2027-03-31',
  timezone: 'Europe/Moscow',
}
const source = { source_type: 'PROJECT', source_id: p.north }
const portfolio = { ...base, sources: [source] }
const grant = (user_id: string) => ({ subject: { user_id }, effect: 'ALLOW', action: 'plan.manage' })
const deny = (user_id: string, action: string) => ({ subject: { user_id }, effect: 'DENY', action })
async function call<T>(
  browser: Browser,
  url: string,
  options: Parameters<Browser['send']>[1] = {},
  status = 200,
) {
  const response = await browser.send(url, options)
  assert.equal(response.statusCode, status, url + ' ' + response.body.slice(0, 1200))
  return response.json<T>()
}
async function allow(
  browser: Browser,
  grants: unknown[] = [grant(smoke.anna)],
  version = 1,
  id: string = p.north,
) {
  await call(browser, '/projects/' + id + '/permission-scheme', put({ bindings: [], grants }, version))
}
async function prepare(t: TestContext) {
  const f = await setup(t)
  const { anna, board } = f
  const team = await call<{ id: string }>(
    anna,
    '/teams',
    post({ name: 'Доставка', board_id: board, member_ids: [smoke.ivan] }),
    201,
  )
  const capacities: PlanCapacity[] = []
  for (const period_start of ['2027-02-01', '2027-02-08', '2027-02-15']) {
    const period_end = new Date(Date.parse(period_start) + 6 * 86400000).toISOString().slice(0, 10)
    const sprint = await call<{ id: string }>(
      anna,
      '/sprints',
      post({
        board_id: board,
        name: 'Спринт ' + period_start,
        goal: 'Быстрые поставки',
        starts_at: period_start + 'T09:00:00Z',
        ends_at: period_end + 'T17:00:00Z',
      }),
      201,
    )
    capacities.push({
      team_id: team.id,
      board_id: board,
      sprint_id: sprint.id,
      period_start,
      period_end,
      unit: 'POINTS',
      capacity: 10,
    })
  }
  const prioritize = (code: string) => ({ priority_id: f.info.priorities.find((p) => p.code === code)!.id })
  return { ...f, team, capacities, prioritize }
}
const schedule = (version: number, locked_issue_ids: string[] = []) => post({ locked_issue_ids }, version)
const apply = (version: number, ...issue_ids: string[]) => post({ issue_ids }, version)
const checkApply = (version: number, ...ids: string[]) => ({ ...apply(version, ...ids), noKey: true })

test('P3-01 P3-03 P3-04 AC-P3-01: combine visible sources, schedule 6 + 4 then 5, clone and apply only selected dates', async (t) => {
  const { anna, ivan, board, team, capacities, prioritize, add, db } = await prepare(t)
  const a = await add('Серьёзная ошибка', 6, prioritize('CRITICAL'))
  const b = await add('Средняя', 5, prioritize('HIGH'))
  const c = await add('Низкая', 4, prioritize('LOW'))
  await call(anna, '/plans', post(portfolio), 403)
  await allow(anna)
  const filter = await call<{ id: string }>(
    anna,
    '/filters',
    post({ name: 'Все задачи', jql: 'project=SHOP', columns: ['key', 'summary'] }),
    201,
  )
  const options = await call<PlanOptions>(anna, '/plans/options')
  assert.equal(options.teams[0]!.board_id, board)
  assert.equal(options.sprints.length, 3)
  assert.equal(options.projects[0]!.can_manage, true)
  const input = {
    ...base,
    sources: [
      source,
      { source_type: 'BOARD', source_id: board },
      { source_type: 'FILTER', source_id: filter.id },
    ],
  }
  const plan = await call<Plan>(anna, '/plans', post(input), 201)
  const url = scenario(plan)
  await call(ivan, url, {}, 404)
  const initial = await read(anna, url)
  assert.equal(initial.issues.length, 3)
  assert.ok(initial.issues.every((i) => i.team_id === team.id && i.can_edit && !i.can_apply))
  const changed = await call<Scenario>(
    anna,
    url,
    patch({ capacities, view: { ...initial.view, group_by_team: true, columns: ['KEY', 'DATES'] } }),
  )
  assert.equal(changed.view.group_by_team, true)
  const first = await call<Scenario>(anna, url + '/schedule', schedule(2))
  assert.equal(first.skipped.length, 0)
  assert.deepEqual(
    first.loads.map((r) => r.used),
    [10, 5, 0],
  )
  assert.deepEqual(first.loads[0]!.issue_ids, [a.id, c.id].sort())
  assert.deepEqual(first.loads[1]!.issue_ids, [b.id])
  const again = await call<Scenario>(anna, url + '/schedule', schedule(first.version))
  assert.deepEqual(again.issues, first.issues)
  assert.deepEqual((await call<{ start_date: null }>(anna, path(a.id))).start_date, null)
  const fork = await call<Scenario>(
    anna,
    '/plans/' + plan.id + '/scenarios',
    post({ name: 'С резервом', source_scenario_id: again.id }, plan.version),
    201,
  )
  assert.deepEqual(fork.issues, first.issues)
  assert.deepEqual(fork.capacities, first.capacities)
  const forkUrl = '/scenarios/' + fork.id
  await call(
    anna,
    forkUrl,
    patch({
      changes: [
        { issue_id: b.id, included: false },
        { issue_id: c.id, start_date: '2027-02-03' },
      ],
    }),
  )
  const compared = await read(anna, forkUrl + '?compare_to=' + again.id)
  assert.deepEqual(compared.comparison!.changes.map((row) => row.issue_id).sort(), [b.id, c.id].sort())
  assert.equal(compared.comparison!.loads_before[1]!.used, 5)
  assert.equal(compared.loads[1]!.used, 0)
  assert.equal((await read(anna, url)).issues.find((i) => i.issue_id === b.id)!.included, true)
  const command = apply(again.version, a.id, c.id)
  const saved = await call<ApplyResult>(anna, url + '/apply', command)
  assert.deepEqual(
    saved.applied.map((row) => row.issue_id),
    [a.id, c.id].sort(),
  )
  assert.deepEqual(await call(anna, url + '/apply', command), saved)
  for (const issue of [a, c]) {
    const live = await call<{ start_date: string; due_date: string }>(anna, path(issue.id))
    assert.equal(live.start_date, capacities[0]!.period_start)
    assert.equal(live.due_date, capacities[0]!.period_end)
  }
  assert.equal((await call<{ start_date: null }>(anna, path(b.id))).start_date, null)
  await withTenant(db, smoke.north, async (tx) => {
    const deltas = await tx
      .selectFrom('plan_changes')
      .select(['issue_id', 'changes'])
      .where('scenario_id', '=', again.id)
      .execute()
    assert.deepEqual(deltas, [
      { issue_id: b.id, changes: { start_date: '2027-02-08', due_date: '2027-02-14' } },
    ])
  })
  const planUrl = '/plans/' + plan.id
  const fresh = await call<Plan>(anna, planUrl)
  assert.equal(fresh.scenarios.length, 2)
  await call(anna, planUrl + '/scenarios', post({ name: 'Текущая ситуация' }, fresh.version), 201)
  const second = await call<Plan>(anna, '/plans', post(portfolio), 201)
  const page = await call<{ has_more: boolean; next_cursor: string }>(anna, '/plans?limit=1')
  assert.equal(page.has_more, true)
  await call(anna, '/plans?limit=1&cursor=' + encodeURIComponent(page.next_cursor))
  const crossPlan = await read(anna, url + '?compare_to=' + second.scenarios[0]!.id)
  assert.equal(crossPlan.comparison!.scenario_id, second.scenarios[0]!.id)
  const baseline = crossPlan.comparison!.baseline!
  assert.equal(baseline.plan_id, second.id)
  assert.equal(baseline.plan_name, second.name)
  assert.equal(baseline.timezone, second.timezone)
  assert.equal(baseline.name, second.scenarios[0]!.name)
  assert.equal(baseline.version, second.scenarios[0]!.version)
  assert.equal(baseline.snapshot_at, second.scenarios[0]!.snapshot_at)
  assert.deepEqual(baseline.references, [])
  await call(ivan, scenario(second) + '?compare_to=' + again.id, {}, 404)
})
test('P3-05 AC-P3-02: atomically preview and replace assignments, count leave once, reject a bad final CSV row', async (t) => {
  const { anna, add } = await setup(t)
  const issue = await add('Нагрузка')
  await allow(anna)
  const plan = await call<Plan>(anna, '/plans', post(portfolio), 201)
  const url = scenario(plan),
    upload = url + '/allocations/import'
  const work = {
    user_id: smoke.ivan,
    week_start: '2027-02-01',
    kind: 'WORK',
    issue_id: issue.id,
    percent: 75,
  }
  const leave = { user_id: smoke.ivan, week_start: '2027-02-01', kind: 'LEAVE', days: 2 }
  const manual = await call<Scenario>(anna, url, patch({ allocations: [work, leave] }))
  assert.equal(manual.people[0]!.seconds, 46 * 3600)
  assert.equal(manual.people[0]!.ratio, 1.15)
  assert.equal(manual.people[0]!.overload, true)
  assert.ok(manual.warnings.some((w) => w.code === 'PERSON_OVERLOAD'))
  const invalid = await call<{ errors: { position: number }[] }>(
    anna,
    url,
    patch({ allocations: [leave, { ...work, issue_id: null }] }, 2),
    422,
  )
  assert.equal(invalid.errors[0]!.position, 2)
  const header = allocationHeader + '\r\n'
  const first = [smoke.anna, '2027-02-01', issue.id, 'WORK', 7200, '', ''].join(',') + '\r\n'
  const invalidRow = [smoke.ivan, '2027-02-01', '', 'LEAVE', '', '', '-1'].join(',')
  const failed = await call<AllocationResult>(
    anna,
    upload,
    post({ csv: header + first + invalidRow, dry_run: false }, 2),
  )
  assert.equal(failed.errors[0]!.row, 3)
  assert.equal(failed.applied, false)
  assert.deepEqual((await read(anna, url)).allocations, manual.allocations)
  const csv = header + first + [smoke.ivan, '2027-02-01', '', 'OTHER', '', '20', ''].join(',')
  const checked = await call<AllocationResult>(anna, upload, post({ csv, dry_run: true }, 2))
  assert.deepEqual(checked, { applied: false, valid: true, count: 2, errors: [], version: 2 })
  const inspect = (csv: string) => post({ csv, dry_run: true, include_preview: true }, 2)
  const invalidPlan = await call<AllocationResult>(anna, upload, inspect(header + first + invalidRow))
  assert.equal(invalidPlan.valid, false)
  assert.equal(invalidPlan.preview, undefined)
  const review = await call<AllocationResult>(anna, upload, inspect(csv))
  assert.deepEqual(review.preview, [
    { user_id: smoke.anna, week_start: '2027-02-01', issue_id: issue.id, kind: 'WORK', seconds: 7200 },
    { user_id: smoke.ivan, week_start: '2027-02-01', issue_id: null, kind: 'OTHER', seconds: 28800 },
  ])
  await call(anna, upload, post({ csv, dry_run: false, include_preview: true }, 2), 422)
  assert.deepEqual((await read(anna, url)).allocations, manual.allocations)
  const applied = await call<AllocationResult>(anna, upload, post({ csv, dry_run: false }, 2))
  assert.equal(applied.preview, undefined)
  await call(anna, upload, inspect(csv), 412)
  assert.equal(applied.version, 3)
  const current = await read(anna, url)
  assert.equal(
    current.people.reduce((sum, row) => sum + row.seconds, 0),
    36000,
  )
  assert.equal(
    current.work.reduce((sum, row) => sum + row.seconds, 0),
    36000,
  )
  assert.equal(current.warnings.length, 0)
  const clone = await call<Scenario>(
    anna,
    '/plans/' + plan.id + '/scenarios',
    post({ name: 'Два сотрудника', source_scenario_id: current.id }, 1),
    201,
  )
  assert.deepEqual(clone.allocations, current.allocations)
  await call(anna, url, patch({ allocations: [] }, 2), 412)
  assert.equal((await call<Scenario>(anna, url, patch({ allocations: [] }, 3))).people.length, 0)
})
const link = (user: Browser, a: string, b: string, version = 1) =>
  call<{ id: string }>(user, path(a) + '/links', post({ target_id: b, kind: 'BLOCKS' }, version), 201)
test('P3-02 P3-03 AC-P3-03: inclusive cycle blocks calculation; stale rows and invalid partial schedules block the entire selection', async (t) => {
  const { anna, add, capacities } = await prepare(t)
  const a = await add('Сначала', 6),
    b = await add('Затем', 2),
    c = await add('Отдельно', 1)
  await link(anna, a.id, b.id)
  const reverse = await link(anna, b.id, a.id, 2)
  await allow(anna)
  const plan = await call<Plan>(anna, '/plans', post(portfolio), 201)
  const url = scenario(plan)
  await call(anna, url, patch({ capacities }))
  const cycle = await call<{ errors: { message: string; position: number }[] }>(
    anna,
    url + '/schedule',
    schedule(2),
    409,
  )
  assert.equal(cycle.errors.length, 3)
  assert.equal(cycle.errors[0]!.message, cycle.errors[2]!.message)
  assert.deepEqual([...new Set(cycle.errors.map((row) => row.message))].sort(), [a.id, b.id].sort())
  assert.equal((await read(anna, url)).version, 2)
  const removed = await anna.send(path(b.id) + '/links/' + reverse.id, {
    method: 'DELETE',
    version: 3,
    key: randomUUID(),
  })
  assert.ok([204, 200].includes(removed.statusCode), removed.body)
  const result = await call<Scenario>(anna, url + '/schedule', schedule(2))
  assert.equal(result.dependencies[0]!.state, 'OK')
  assert.equal(result.issues.find((i) => i.issue_id === b.id)!.start_date, '2027-02-08')
  const previewUrl = url + '/apply/preview'
  const incomplete = await call<{ errors: { field: string; code: string; message: string }[] }>(
    anna,
    previewUrl,
    checkApply(3, b.id),
    409,
  )
  assert.ok(
    incomplete.errors.some(
      (e) => e.field === 'issues.' + b.id && e.code === 'INCOMPLETE' && e.message === a.id,
    ),
  )
  await call(anna, url + '/apply', apply(3, b.id), 409)
  await call(anna, previewUrl, checkApply(2, a.id, b.id), 412)
  const checked = await call<ApplyPreview>(anna, previewUrl, checkApply(3, b.id, a.id))
  assert.equal(checked.version, 3)
  assert.deepEqual(
    checked.changes.map((c) => c.issue_id),
    [a.id, b.id].sort(),
  )
  for (const entry of checked.changes) {
    assert.equal(entry.version, result.issues.find((i) => i.issue_id === entry.issue_id)!.version)
    assert.deepEqual(entry.fields, ['start_date', 'due_date'])
  }
  assert.deepEqual(await call(anna, previewUrl, checkApply(3, a.id, b.id)), checked)
  assert.deepEqual(await read(anna, url), result)
  const issue = await call<{ version: number }>(anna, path(a.id))
  await call(anna, path(a.id), patch({ summary: 'Исправлено параллельно' }, issue.version))
  await call(anna, previewUrl, checkApply(3, a.id, b.id), 412)
  const stale = await call<{ errors: { field: string }[] }>(anna, url + '/apply', apply(3, a.id, b.id), 412)
  assert.ok(stale.errors.some((error) => error.field === 'issues.' + a.id))
  await call(anna, url + '/apply', apply(3, b.id), 412)
  const changed = await read(anna, url)
  assert.ok(changed.issues.find((i) => i.issue_id === a.id)!.stale)
  for (const item of [a, b])
    assert.equal((await call<{ start_date: null }>(anna, path(item.id))).start_date, null)
  await call(anna, url + '/apply', apply(3, c.id))
  assert.equal((await read(anna, url)).issues.find((i) => i.issue_id === a.id)!.stale, true)
  const recalculated = await call<Scenario>(anna, url + '/schedule', schedule(4, [c.id]))
  assert.ok(recalculated.issues.every((i) => !i.stale))
  const bad = await call<Scenario>(
    anna,
    url,
    patch({ changes: [{ issue_id: b.id, start_date: '2027-02-07' }] }, 5),
  )
  assert.equal(bad.dependencies[0]!.state, 'VIOLATION')
  await call(anna, previewUrl, checkApply(6, a.id, b.id), 409)
  await call(anna, url + '/apply', apply(6, a.id, b.id), 409)
  await call(anna, url + '/schedule', schedule(6, [c.id]))
  const saved = await call<ApplyResult>(anna, url + '/apply', apply(7, a.id, b.id))
  assert.equal(saved.applied.length, 2)
  assert.ok((await read(anna, url)).issues.every((i) => !i.stale && !i.can_apply))
})

test('P3-05 AC-P3-03: changing or deleting a shared release leaves all local versions untouched, enforces scope, and survives cloning', async (t) => {
  const { anna } = await setup(t)
  await allow(anna)
  const local = []
  for (const [name, target_date] of [
    ['1.2', '2027-02-15'],
    ['1.3', '2027-02-22'],
  ] as const) {
    const row = await call<{ id: string }>(anna, project + '/releases', post({ name, target_date }), 201)
    local.push({ id: row.id, target_date })
  }
  const plan = await call<Plan>(anna, '/plans', post(portfolio), 201)
  const url = scenario(plan)
  const shared = { name: 'Мобильный клиент', target_date: '2027-03-01', release_ids: local.map((r) => r.id) }
  await call(anna, url, patch({ releases: [{ ...shared, release_ids: [randomUUID()] }] }), 422)
  const result = await call<Scenario>(anna, url, patch({ releases: [shared] }))
  const item = result.releases[0]!
  assert.equal(item.name, shared.name)
  const copy = await call<Scenario>(
    anna,
    '/plans/' + plan.id + '/scenarios',
    post({ name: 'Далее', source_scenario_id: result.id }, 1),
    201,
  )
  assert.notEqual(copy.releases[0]!.id, item.id)
  await call(anna, url, patch({ releases: [copy.releases[0]] }, 2), 422)
  await call(anna, url, patch({ releases: [{ ...item, name: 'Общий', target_date: null }] }, 2))
  const cleared = await call<Scenario>(anna, url, patch({ releases: [] }, 3))
  assert.deepEqual(cleared.releases, [])
  assert.equal((await read(anna, '/scenarios/' + copy.id)).releases.length, 1)
  await call(anna, '/scenarios/' + copy.id, patch({ releases: [] }))
  for (const release of local) {
    const { release: result } = await call<{ release: { target_date: string; version: number } }>(
      anna,
      '/releases/' + release.id,
    )
    assert.equal(result.target_date, release.target_date)
    assert.equal(result.version, 1)
  }
})
test('P3-01 P3-02 P3-03 AC-Q2-04: two teams simulate an epic move; external change returns 412, recalculation propagates the new fixed boundary', async (t) => {
  const { anna, add, epic, make, capacities, team } = await prepare(t)
  const board_id = await make({ name: 'Расчёты' })
  const other = await call<{ id: string }>(anna, '/teams', post({ name: 'Финансы', board_id }), 201)
  const second: PlanCapacity[] = []
  for (const period of capacities) {
    const s = await call<{ id: string }>(
      anna,
      '/sprints',
      post({
        board_id,
        name: 'Финансы ' + period.period_start,
        goal: 'Проверить оплату',
        starts_at: period.period_start + 'T09:00:00Z',
        ends_at: period.period_end + 'T16:00:00Z',
      }),
      201,
    )
    second.push({ ...period, board_id, team_id: other.id, sprint_id: s.id })
  }
  const a = await add('Новый каталог', 3, { type_id: epic, labels: ['portfolio'] })
  const b = await add('Оплата счетов', 4, { labels: ['portfolio'] })
  const outside = await add('Аудит', 1, { due_date: '2027-01-31' })
  await link(anna, outside.id, a.id)
  await link(anna, a.id, b.id, 2)
  await allow(anna)
  const filter = await call<{ id: string }>(
    anna,
    '/filters',
    post({ name: 'Портфель', jql: 'labels = "portfolio"', columns: ['key', 'summary'] }),
    201,
  )
  const plan = await call<Plan>(
    anna,
    '/plans',
    post({ ...base, sources: [{ source_type: 'FILTER', source_id: filter.id }] }),
    201,
  )
  const original = await read(anna, scenario(plan))
  assert.equal(original.issues.length, 2)
  assert.ok(original.issues.every((i) => i.team_id === null && i.team_ids.length === 2))
  assert.deepEqual(
    original.external.map((i) => i.issue_id),
    [outside.id],
  )
  const fork = await call<Scenario>(
    anna,
    '/plans/' + plan.id + '/scenarios',
    post({ name: 'Другие сроки', source_scenario_id: original.id }, 1),
    201,
  )
  const url = '/scenarios/' + fork.id
  await call(
    anna,
    url,
    patch({
      changes: [
        { issue_id: a.id, team_id: team.id },
        { issue_id: b.id, team_id: other.id },
      ],
      capacities: [...capacities, ...second],
    }),
  )
  const calculated = await call<Scenario>(anna, url + '/schedule', schedule(2))
  assert.equal(calculated.issues.find((i) => i.issue_id === a.id)!.start_date, '2027-02-01')
  assert.equal(calculated.issues.find((i) => i.issue_id === b.id)!.start_date, '2027-02-08')
  const diff = await read(anna, url + '?compare_to=' + original.id)
  assert.equal(diff.comparison!.changes.length, 2)
  assert.ok(diff.comparison!.risks_removed.some((w) => w.code === 'INCOMPLETE'))
  await call(anna, path(outside.id), patch({ due_date: '2027-02-07' }, 2))
  await call(anna, url + '/apply', apply(3, a.id, b.id), 412)
  for (const id of [a.id, b.id])
    assert.equal((await call<{ start_date: null }>(anna, path(id))).start_date, null)
  const stale = await read(anna, url)
  assert.equal(stale.external[0]!.due_date, '2027-02-07')
  assert.equal(stale.dependencies.find((d) => d.source_id === outside.id)!.state, 'VIOLATION')
  const fresh = await call<Scenario>(anna, url + '/schedule', schedule(3))
  assert.equal(fresh.issues.find((i) => i.issue_id === a.id)!.start_date, '2027-02-08')
  assert.equal(fresh.issues.find((i) => i.issue_id === b.id)!.start_date, '2027-02-15')
  await call(anna, url + '/apply', apply(4, a.id, b.id))
  assert.equal((await call<{ start_date: string }>(anna, path(b.id))).start_date, '2027-02-15')
  assert.equal((await call<{ due_date: string }>(anna, path(outside.id))).due_date, '2027-02-07')
})
test('P3-01: initiative links epics in two projects without moving ordinary parents and requires explicit grants at both ends', async (t) => {
  const { anna, ivan, add, epic, child, db } = await setup(t)
  const extra = await call<ProjectDetail>(
    anna,
    '/projects',
    post({ key: 'APPS', name: 'Клиент', kind: 'SOFTWARE', template: 'SCRUM' }),
    201,
  )
  const info = await call<ProjectDetail>(anna, '/projects/' + extra.id)
  const sibling = await call<IssueDetail>(
    anna,
    '/projects/' + extra.id + '/issues',
    post({ type_id: info.types.find((x) => x.level === 1)!.id, summary: 'Большой релиз' }),
    201,
  )
  const primary = await add('Новая корзина', null, { type_id: epic })
  const task = await add('Подготовка', null, { parent_id: primary.id })
  const sub = await add('Подготовка текста', null, {
    type_id: child,
    parent_id: task.id,
    labels: ['childonly'],
  })
  await allow(anna)
  const combined = { ...base, sources: [source, { source_type: 'PROJECT', source_id: extra.id }] }
  await call(anna, '/plans', post(combined), 403)
  await allow(anna, [grant(smoke.anna)], 1, extra.id)
  const plan = await call<Plan>(anna, '/plans', post(combined), 201)
  const url = scenario(plan),
    newParent = '/plans/' + plan.id + '/initiatives'
  await call(ivan, url, {}, 404)
  await call(anna, newParent, post({ project_id: p.south, name: 'Инициатива' }, 1), 404)
  const initiative = await call<{ id: string }>(
    anna,
    newParent,
    post({ project_id: extra.id, name: 'Мобильная торговля' }, 1),
    201,
  )
  await call(anna, newParent, post({ project_id: p.north, name: 'Другой план' }, 1), 412)
  for (const entry of [
    { issue_id: task.id, initiative_id: initiative.id },
    { issue_id: primary.id, initiative_id: primary.id },
  ]) {
    await call(anna, url, patch({ changes: [entry] }), 422)
  }
  await call(anna, url, patch({ changes: [{ issue_id: primary.id, initiative_id: randomUUID() }] }), 404)
  const changes = [primary.id, sibling.id].map((issue_id) => ({ issue_id, initiative_id: initiative.id }))
  const pending = await call<Scenario>(anna, url, patch({ changes }))
  assert.equal(pending.issues.filter((i) => i.initiative_id === initiative.id).length, 2)
  await withTenant(db, smoke.north, async (tx) =>
    assert.deepEqual(await tx.selectFrom('portfolio_parents').selectAll().execute(), []),
  )
  await allow(anna, [], 2, extra.id)
  await call(anna, url + '/apply/preview', checkApply(2, primary.id, sibling.id), 403)
  await call(anna, url + '/apply', apply(2, primary.id, sibling.id), 403)
  await allow(anna, [grant(smoke.anna)], 3, extra.id)
  const parentReview = await call<ApplyPreview>(
    anna,
    url + '/apply/preview',
    checkApply(2, primary.id, sibling.id),
  )
  assert.deepEqual(
    parentReview.changes.map((row) => row.fields),
    [['initiative_id'], ['initiative_id']],
  )
  await withTenant(db, smoke.north, async (tx) =>
    assert.deepEqual(await tx.selectFrom('portfolio_parents').selectAll().execute(), []),
  )
  await call(anna, url + '/apply', apply(2, primary.id, sibling.id))
  const live = await read(anna, url)
  const rejectType = await call<{ errors: { code: string }[] }>(
    anna,
    path(sibling.id) + '/convert/preview',
    { ...post({ type_id: info.types.find((x) => x.level === 0)!.id }), noKey: true },
    422,
  )
  assert.equal(rejectType.errors[0]!.code, 'PORTFOLIO_PARENT')
  assert.equal(live.issues.find((i) => i.issue_id === task.id)!.parent_id, primary.id)
  assert.equal(live.issues.find((i) => i.issue_id === sub.id)!.parent_id, task.id)
  assert.equal(live.issues.find((i) => i.issue_id === primary.id)!.parent_id, null)
  await withTenant(db, smoke.north, async (tx) => {
    const refs = await tx.selectFrom('portfolio_parents').selectAll().execute()
    assert.deepEqual(refs.map((r) => r.issue_id).sort(), [primary.id, sibling.id].sort())
  })
  const filter = await call<{ id: string }>(
    anna,
    '/filters',
    post({ name: 'Подзадача', jql: 'labels = "childonly"', columns: ['key'] }),
    201,
  )
  const nestedPlan = await call<Plan>(
    anna,
    '/plans',
    post({ ...base, sources: [{ source_type: 'FILTER', source_id: filter.id }] }),
    201,
  )
  const nested = await read(anna, scenario(nestedPlan))
  assert.equal(nested.issues.length, 1)
  assert.deepEqual(
    nested.ancestors.map((r) => r.issue_id),
    [task.id, primary.id],
  )
  assert.equal(nested.ancestors[1]!.initiative_id, initiative.id)
  const scoped = await read(anna, scenario(nestedPlan) + '?compare_to=' + live.id)
  assert.deepEqual(
    scoped.comparison!.baseline!.initiatives.map((row) => row.id),
    [initiative.id],
  )
  assert.ok(
    scoped.comparison!.changes.some(
      (row) =>
        row.issue_id === sibling.id && row.before?.initiative_id === initiative.id && row.after === null,
    ),
  )
  const isolated = await call<Plan>(anna, '/plans', post(portfolio), 201)
  const view = JSON.stringify(await read(ivan, scenario(isolated)))
  assert.ok(!view.includes(initiative.id) && !view.includes('Мобильная торговля') && !view.includes(extra.id))
  await allow(anna, [], 4, extra.id)
  await call(
    anna,
    '/organization/grants',
    put({ grants: [{ subject: { user_id: smoke.anna }, effect: 'ALLOW', action: 'bulk.use' }] }),
  )
  const batch = await call<{ data: { error_code: string | null }[] }>(
    anna,
    '/batches/preview',
    post({
      operation: 'MOVE',
      selection: { issues: [{ id: sibling.id, version: 2 }] },
      parameters: { project_id: p.north },
    }),
  )
  assert.equal(batch.data[0]!.error_code, 'FORBIDDEN')
  await call(
    anna,
    scenario(isolated),
    patch({ changes: [{ issue_id: primary.id, initiative_id: null }] }),
    403,
  )
  await allow(anna, [grant(smoke.anna)], 5, extra.id)
  await call(anna, url, patch({ changes: [{ issue_id: primary.id, initiative_id: null }] }, 3))
  await call(anna, url + '/apply', apply(4, primary.id))
  assert.equal((await read(anna, url)).issues.find((i) => i.issue_id === primary.id)!.initiative_id, null)
})

test('P3-01 P3-02 B1-04: no privilege from team membership, hidden dependency IDs never appear and plan.manage cannot substitute for issue.edit', async (t) => {
  const { anna, ivan, add, capacities, team, login } = await prepare(t)
  const security = await call<{ id: string }>(
    anna,
    project + '/security-levels',
    post({ name: 'Дирекция', members: [{ role: 'project_admin' }] }),
    201,
  )
  const secret = await add('Закрытые расходы', 4, { security_level_id: security.id, due_date: '2027-01-29' })
  const visible = await add('Резерв', 2)
  const independent = await add('Другая запись', 1)
  await link(anna, secret.id, visible.id)
  await allow(anna)
  const plan = await call<Plan>(anna, '/plans', post(portfolio), 201)
  const url = scenario(plan)
  await call(
    anna,
    url,
    patch({
      capacities,
      allocations: [
        { week_start: '2027-02-01', issue_id: secret.id, user_id: smoke.ivan, kind: 'WORK', percent: 15 },
      ],
    }),
  )
  const owner = await login('owner@north.test')
  await call(owner, url, {}, 404)
  const member = await read(ivan, url)
  assert.equal(member.can_manage, false)
  assert.equal(member.incomplete, true)
  assert.equal(member.dependencies.length, 0)
  assert.equal(member.allocations.length, 0)
  for (const value of [secret.id, secret.key, secret.summary])
    assert.ok(!JSON.stringify(member).includes(value))
  await call(ivan, url, patch({ name: 'Только просмотр' }, 2), 403)
  await allow(anna, [grant(smoke.anna), grant(smoke.ivan), deny(smoke.ivan, 'issue.edit')], 2)
  await call(ivan, url, patch({ allocations: [] }, 2), 403)
  await call(
    ivan,
    url + '/allocations/import',
    post(
      {
        csv: 'user_id,week_start,kind,days\n' + smoke.ivan + ',2027-02-01,LEAVE,1',
        dry_run: true,
        include_preview: true,
      },
      2,
    ),
    403,
  )
  await call(ivan, url, patch({ changes: [{ issue_id: secret.id, due_date: null }] }, 2), 404)
  const owned = await call<Plan>(ivan, '/plans', post(portfolio), 201)
  const mine = scenario(owned)
  const masked = await read(ivan, mine + '?compare_to=' + member.id)
  assert.equal(masked.comparison!.baseline!.incomplete, true)
  const reverse = await read(ivan, url + '?compare_to=' + owned.scenarios[0]!.id)
  for (const value of [secret.id, secret.key, secret.summary]) {
    assert.ok(!JSON.stringify(masked).includes(value))
    assert.ok(!JSON.stringify(reverse).includes(value))
  }
  await call(ivan, mine, patch({ capacities }))
  const simulated = await call<Scenario>(ivan, mine + '/schedule', schedule(2))
  assert.ok(simulated.skipped.some((w) => w.issue_id === visible.id && w.code === 'INCOMPLETE'))
  assert.ok(!JSON.stringify(simulated).includes(secret.id))
  assert.ok(simulated.issues.every((i) => !i.can_edit && !i.can_apply))
  await call(ivan, mine + '/apply', apply(3, independent.id), 403)
  await call(ivan, mine + '/apply/preview', checkApply(3, independent.id), 403)
  await call(ivan, mine + '/apply/preview', checkApply(3, secret.id), 404)
  await allow(anna, [grant(smoke.anna), grant(smoke.ivan)], 3)
  await call(ivan, mine + '/apply', apply(3, independent.id))
  await allow(anna, [grant(smoke.anna), grant(smoke.ivan), deny(smoke.ivan, 'plan.manage')], 4)
  await call(ivan, mine + '/schedule', schedule(4), 403)
  const features = '/organization/features'
  await call(anna, features, put({ profile: 'CUSTOM', modules: ['PLANS'], limits: presets.SCALE.limits }))
  const options = await call<PlanOptions>(anna, '/plans/options')
  assert.equal(options.teams_enabled, false)
  assert.deepEqual(options.teams, [])
  const limited = await read(anna, url)
  assert.ok(!JSON.stringify(limited).includes(team.id))
  await call(anna, url, patch({ changes: [{ issue_id: visible.id, team_id: team.id }] }, 2), 403)
  await call(anna, features, put({ profile: 'CORE' }, 2))
  assert.equal((await call<{ code: string }>(anna, url, {}, 403)).code, 'FEATURE_DISABLED')
  await call(anna, '/plans', post(portfolio), 403)
})
test('P3-04: filtered Kanban board uses strict Monday periods in seconds and concurrent changes require If-Match', async (t) => {
  const { anna, ivan, add, make } = await setup(t)
  const item = await add('Неделя', 13, { original_seconds: 7200, labels: ['week'] })
  await add('Другой поток', 1, { original_seconds: 3600 })
  const filter = await call<{ id: string }>(
    anna,
    '/filters',
    post({ name: 'Очередь', jql: 'labels = "week"', columns: ['key'] }),
    201,
  )
  const board_id = await make({
    kind: 'KANBAN',
    name: 'Операции',
    home_project_id: p.north,
    project_id: null,
    filter_id: filter.id,
  })
  const { id: team_id } = await call<{ id: string }>(
    anna,
    '/teams',
    post({ name: 'Поддержка', board_id }),
    201,
  )
  await allow(anna)
  const board = { source_type: 'BOARD', source_id: board_id }
  await call(anna, '/plans', post({ ...base, sources: [board, board] }), 422)
  await call(anna, '/plans', post({ ...base, sources: [{ ...board, source_id: randomUUID() }] }), 404)
  const plan = await call<Plan>(anna, '/plans', post({ ...base, sources: [board] }), 201)
  const url = scenario(plan)
  await call(ivan, url, {}, 404)
  assert.deepEqual(plan.project_ids, [p.north])
  const first = {
    team_id,
    board_id,
    period_start: '2027-02-01',
    period_end: '2027-02-07',
    unit: 'SECONDS',
    capacity: 0,
  }
  const second = { ...first, period_start: '2027-02-08', period_end: '2027-02-14', capacity: 7200 }
  await call(anna, url, patch({ capacities: [{ ...first, unit: 'POINTS' }] }), 422)
  await call(anna, url, patch({ capacities: [first, first] }), 422)
  await call(anna, url, patch({ changes: [{ issue_id: item.id, team_id: randomUUID() }] }), 422)
  await call(
    anna,
    url,
    patch({ changes: [{ issue_id: item.id, start_date: '2027-01-03', due_date: '2027-01-01' }] }),
    422,
  )
  const results = await Promise.all([
    anna.send(url, patch({ capacities: [first, second] })),
    anna.send(url, patch({ capacities: [first, second] })),
  ])
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 412])
  const planned = await call<Scenario>(anna, url + '/schedule', schedule(2))
  assert.equal(planned.issues.length, 1)
  assert.equal(planned.loads[0]!.ratio, null)
  assert.equal(planned.loads[0]!.no_resource, true)
  assert.equal(planned.loads[1]!.ratio, 1)
  assert.deepEqual(planned.loads[1]!.issue_ids, [item.id])
  assert.equal(planned.issues[0]!.start_date, second.period_start)
  await call(anna, url + '/schedule', schedule(3, [randomUUID()]), 404)
  await call(anna, url, patch({ capacities: [] }, 3))
  const skipped = await call<Scenario>(anna, url + '/schedule', schedule(4))
  assert.equal(skipped.skipped[0]!.code, 'NO_CAPACITY')
  assert.equal(skipped.issues[0]!.start_date, null)
  await call(anna, url + '/apply', apply(5, item.id), 422)
})
