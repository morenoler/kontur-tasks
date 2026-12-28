import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sql } from 'kysely'
import { expireReports } from '../../packages/domain/src/report-runs.js'
import { withTenant } from '../../packages/db/src/index.js'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { smoke, type Browser } from '../fixtures/api.js'
import { setup, members, start, finish, complete, post, patch, project, step } from '../fixtures/sprints.js'
const today = new Date().toISOString().slice(0, 10)
function report(user: Browser, source_id: string, kind: string, extra: Record<string, unknown> = {}) {
  return user.send('/reports/query', {
    method: 'POST',
    body: {
      report: kind,
      source_type: 'SPRINT',
      source_id,
      from: today,
      to: today,
      timezone: 'UTC',
      ...extra,
    },
  })
}
test('P5-01 P5-02 P5-03 AC-P5-01: 8 planned, 13 scope, 3 done, 10 remaining, stable after a later estimate change', async (t) => {
  const { anna, ivan, add, plan, board } = await setup(t)
  const a = await add('Сборка', 3),
    b = await add('Проверка', 5),
    c = await add('Доставка', 2)
  const url = await plan('Запуск')
  const id = url.slice('/sprints/'.length)
  await anna.send(url + '/members', members([a.id, b.id]))
  await anna.send(url + '/start', start())
  await finish(anna, a)
  await anna.send(url + '/members', members([c.id], 3))
  await anna.send('/issues/' + b.id, patch({ points: 8 }))
  const current = await report(anna, id, 'BURNDOWN')
  assert.equal(current.statusCode, 200, current.body)
  assert.equal(current.json().series[0].actual, null)
  assert.equal(current.json().totals.remaining, 10)
  const preview = (await anna.send(url + '/completion')).json()
  const close = await anna.send(
    url + '/complete',
    complete(preview.preview_token, 4, { kind: 'NEW', name: 'Ещё один' }),
  )
  assert.equal(close.statusCode, 200, close.body)
  const updated = await anna.send('/issues/' + b.id, patch({ points: 13 }, 2))
  assert.equal(updated.statusCode, 200, updated.body)
  for (const kind of ['SPRINT', 'BURNDOWN', 'BURNUP', 'VELOCITY']) {
    const r = await report(anna, id, kind)
    assert.equal(r.statusCode, 200, r.body)
    const run = r.json()
    assert.equal(run.basis, 'SPRINT_EVENTS')
    assert.equal(run.timezone, 'UTC')
    assert.equal(run.source_name, 'Запуск')
    assert.equal(Date.parse(run.expires_at) - Date.parse(run.as_of), 900000)
    const s = run.series[0]
    assert.equal(s.unit, 'POINTS')
    assert.equal(s.plan, 8)
    assert.equal(s.actual, 3)
    assert.equal(s.points[0].phase, 'START')
    assert.equal(s.points.at(-1).phase, 'FINISH')
    assert.equal(run.totals.scope, 13)
    assert.equal(run.totals.done, 3)
    assert.equal(run.totals.remaining, 10)
    assert.equal(run.totals.unestimated, 0)
    assert.deepEqual(
      s.markers.map((m: { kind: string }) => m.kind),
      ['JOIN', 'REESTIMATE'],
    )
    const items = '/reports/runs/' + run.run_id + '/items?segment=REMAINING&limit=1'
    assert.equal((await ivan.send(items)).statusCode, 404)
    const page = (await anna.send(items)).json()
    assert.equal(page.data.length, 1)
    assert.ok(page.next_cursor)
    const next = (await anna.send(items + '&cursor=' + page.next_cursor)).json()
    assert.deepEqual(new Set([page.data[0].id, next.data[0].id]), new Set([b.id, c.id]))
  }
  const velocity = (await report(anna, board, 'VELOCITY', { source_type: 'BOARD' })).json()
  assert.equal(velocity.series[0].plan, 8)
  assert.equal(velocity.series[0].actual, 3)
})

test('P5-01 P5-03 B1-05: restrictions apply before aggregation, removal/rejoin has one result, expired detail is unavailable', async (t) => {
  const { anna, ivan, add, plan, db } = await setup(t)
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Коммерческий отдел', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const hidden = await add('Конфиденциально', 100, { security_level_id: level.id })
  const visible = await add('Доставка', 5),
    other = await add('Правка')
  const url = await plan('Выпуск')
  const id = url.slice(9)
  await anna.send(url + '/members', members([hidden.id, visible.id, other.id]))
  await anna.send(url + '/start', start())
  await anna.send(url + '/members', members([], 3, { remove_ids: [visible.id, other.id] }))
  await anna.send(url + '/members', members([visible.id], 4))
  const before = await finish(anna, visible)
  await step(anna, before, 'TODO')
  const result = await report(ivan, id, 'SPRINT')
  assert.equal(result.statusCode, 200, result.body)
  assert.ok(!result.body.includes(hidden.id))
  assert.ok(!result.body.includes(hidden.key))
  const run = result.json()
  assert.equal(run.series[0].plan, 5)
  assert.equal(run.series[0].points[0].unestimated, 1)
  assert.equal(run.totals.remaining, 5)
  assert.equal(run.totals.done, 0)
  assert.equal(run.series[0].markers.length, 3)
  const root = '/reports/runs/' + run.run_id + '/items?segment='
  const removed = (await ivan.send(root + 'REMOVED')).json().data
  assert.equal(removed.length, 1)
  assert.equal(removed[0].id, other.id)
  assert.equal((await ivan.send(root + 'REMAINING')).json().data[0].id, visible.id)
  await withTenant(db, smoke.north, (tx) =>
    sql`update public.report_runs set snapshot_at=now()-interval '20 minutes',expires_at=now()-interval '5 minutes' where id=${run.run_id}::uuid`.execute(
      tx,
    ),
  )
  assert.equal((await ivan.send(root + 'DONE')).statusCode, 410)
  await withTenant(db, smoke.north, expireReports)
  const leftovers = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('report_run_items').select('id').where('run_id', '=', run.run_id).execute(),
  )
  assert.equal(leftovers.length, 0)
  assert.equal((await ivan.send(root + 'REMAINING')).statusCode, 410)
})

test('P5-01: current project, board and private filter history, explicit quick filters and invalid queries', async (t) => {
  const { anna, ivan, add, make } = await setup(t)
  const a = await add('Прототип', 2)
  await add('Набросок', 7)
  await finish(anna, a)
  const board = await make({
    kind: 'KANBAN',
    quick_filters: [{ name: 'Макет', query: 'summary ~ "Прототип"' }],
  })
  const quick = (await anna.send('/boards/' + board)).json().quick_filters[0].id
  const filter = (
    await anna.send(
      '/filters',
      post({ name: 'Прототип', columns: ['issue', 'summary'], jql: 'summary ~ "Прототип"' }),
    )
  ).json()
  const projectReport = await report(anna, p.north, 'BURNUP', { source_type: 'PROJECT', unit: 'POINTS' })
  assert.equal(projectReport.statusCode, 200, projectReport.body)
  assert.equal(projectReport.json().basis, 'CURRENT_SELECTION')
  assert.equal(projectReport.json().totals.scope, 9)
  assert.equal(projectReport.json().totals.done, 2)
  const full = await report(anna, board, 'BURNDOWN', { source_type: 'BOARD' })
  assert.equal(full.json().totals.scope, 9)
  const narrow = await report(anna, board, 'BURNDOWN', {
    source_type: 'BOARD',
    filters: { quick_filter_ids: [quick] },
  })
  assert.equal(narrow.json().totals.scope, 2)
  assert.equal(narrow.json().filters.quick_filter_ids[0], quick)
  const selected = await report(anna, filter.id, 'BURNUP', { source_type: 'FILTER', unit: 'COUNT' })
  assert.equal(selected.json().totals.count, 1)
  assert.equal((await report(ivan, filter.id, 'BURNUP', { source_type: 'FILTER' })).statusCode, 404)
  for (const extra of [
    { timezone: 'Unknown/Zone' },
    { from: '2035-01-01', to: '2025-10-05' },
    { filters: { quick_filter_ids: [board] } },
    { filters: { jql: 'unknown = no' } },
  ])
    assert.equal((await report(anna, board, 'BURNUP', { source_type: 'BOARD', ...extra })).statusCode, 422)
})

test('P5-01 P5-03: mixed units never share a total and a revoked permission invalidates the drill-down', async (t) => {
  const { anna, ivan, board, add, plan, config } = await setup(t)
  const a = await add('Проверка', 5, { original_seconds: 7200 })
  const s1 = await plan('В баллах')
  await anna.send(s1 + '/members', members([a.id]))
  await anna.send(s1 + '/start', start())
  const preview = (await anna.send(s1 + '/completion')).json()
  assert.equal((await anna.send(s1 + '/complete', complete(preview.preview_token, 3))).statusCode, 200)
  const change = await anna.send('/boards/' + board, {
    ...members([]),
    body: { ...config, estimate_unit: 'SECONDS' },
  })
  assert.equal(change.statusCode, 200)
  const s2 = await plan('В секундах')
  await anna.send(s2 + '/members', members([a.id]))
  await anna.send(s2 + '/start', start())
  const result = (await report(ivan, board, 'VELOCITY', { source_type: 'BOARD' })).json()
  assert.equal(result.totals, null)
  assert.ok(result.warnings.includes('MIXED_UNITS'))
  assert.equal(result.series[0].unit, 'POINTS')
  assert.equal(result.series[0].actual, 0)
  assert.equal(result.series[1].unit, 'SECONDS')
  assert.equal(result.series[1].plan, 7200)
  assert.equal(result.series[1].actual, null)
  const path = '/reports/runs/' + result.run_id + '/items?segment=REMAINING&series_id=' + result.series[1].id
  assert.equal((await ivan.send(path)).json().data[0].id, a.id)
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Совет', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const hidden = await anna.send('/issues/' + a.id, patch({ security_level_id: level.id }))
  assert.equal(hidden.statusCode, 200, hidden.body)
  assert.equal((await ivan.send(path)).statusCode, 410)
  const recalculated = (await report(ivan, board, 'VELOCITY', { source_type: 'BOARD' })).json()
  assert.equal(recalculated.series[0].plan, 0)
  assert.equal(recalculated.series[1].plan, 0)
})

test('P5-01 P5-02 P5-03: empty and unit-filtered history, active Scrum selection and second-based re-estimation', async (t) => {
  const { anna, board, add, plan } = await setup(t)
  const item = await add('Итоговая проверка', null, { original_seconds: 3600 })
  await add('Вне спринта', 8, { original_seconds: 900 })
  const source = { source_type: 'BOARD' }
  const initial = await report(anna, board, 'VELOCITY', source)
  assert.equal(initial.statusCode, 200, initial.body)
  assert.deepEqual(initial.json().series, [])
  assert.deepEqual(initial.json().warnings, ['EMPTY_PERIOD'])
  assert.equal(initial.json().totals, null)
  const url = await plan('Состав')
  assert.equal((await anna.send(url + '/members', members([item.id]))).statusCode, 200)
  const launched = await anna.send(url + '/start', start())
  assert.equal(launched.statusCode, 200, launched.body)
  const history = await report(anna, board, 'VELOCITY', { ...source, unit: 'POINTS' })
  assert.equal(history.json().totals.unestimated, 1)
  assert.deepEqual(history.json().warnings, ['UNESTIMATED'])
  const wrongUnit = await report(anna, board, 'VELOCITY', { ...source, unit: 'SECONDS' })
  assert.deepEqual(wrongUnit.json().warnings, ['EMPTY_PERIOD'])
  assert.deepEqual(wrongUnit.json().series, [])
  const updated = await anna.send('/issues/' + item.id, patch({ original_seconds: 5400 }))
  assert.equal(updated.statusCode, 200, updated.body)
  await finish(anna, updated.json())
  const current = await report(anna, board, 'BURNUP', { ...source, unit: 'SECONDS' })
  assert.equal(current.statusCode, 200, current.body)
  assert.deepEqual(current.json().totals, { scope: 5400, done: 5400, remaining: 0, count: 1, unestimated: 0 })
  assert.ok(
    current
      .json()
      .series[0].markers.some(
        (m: { kind: string; before: number; after: number }) =>
          m.kind === 'REESTIMATE' && m.before === 3600 && m.after === 5400,
      ),
  )
  const filtered = await report(anna, board, 'BURNUP', {
    ...source,
    filters: { jql: 'summary ~ "Вне спринта"' },
  })
  assert.equal(filtered.statusCode, 200, filtered.body)
  assert.equal(filtered.json().totals.count, 0)
  for (const [kind, extra] of [
    ['SPRINT', source],
    ['VELOCITY', { source_type: 'PROJECT' }],
    ['BURNDOWN', { source_type: 'PROJECT', filters: { quick_filter_ids: [board] } }],
    ['BURNUP', { ...source, from: '2001-01-01', to: '2020-01-01' }],
  ] as const) {
    const result = await report(anna, extra.source_type === 'PROJECT' ? p.north : board, kind, extra)
    assert.equal(result.statusCode, 422, result.body)
  }
})
