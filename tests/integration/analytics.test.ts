import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import type { ReportQuery, ReportResponse } from '../../packages/contracts/src/reports.js'
import { setup, post, patch, project, finish, step } from '../fixtures/sprints.js'
import { smoke, type Browser } from '../fixtures/api.js'

const today = new Date().toISOString().slice(0, 10)
const yesterday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10)
const run = (user: Browser, report: ReportQuery['report'], more: Partial<ReportQuery> = {}) =>
  user.send(
    '/reports/query',
    post({
      source_id: p.north,
      source_type: 'PROJECT',
      report,
      from: yesterday,
      to: today,
      timezone: 'UTC',
      ...more,
    }),
  )
const ok = async (...args: Parameters<typeof run>) => {
  const response = await run(...args)
  assert.equal(response.statusCode, 200, response.body)
  return response.json<ReportResponse>()
}
const drill = (user: Browser, result: ReportResponse, segment: string) =>
  user.send('/reports/runs/' + result.run_id + '/items?segment=' + segment)
test('P5-04 AC-P5-02: board status history keeps one issue in its last column and ignores a task which is still inside', async (t) => {
  const { anna, ivan, make, add } = await setup(t)
  const board = await make({ kind: 'KANBAN' })
  const view = (await anna.send('/boards/' + board)).json()
  const done = await finish(anna, await add('Поставка'))
  await step(anna, await add('Подготовка'), 'DOING')
  const source = { source_type: 'BOARD' as const, source_id: board }
  const settings = { column_ids: [view.columns[1].id] }
  const result = await ok(anna, 'CONTROL', { ...source, settings })
  assert.equal(result.analysis!.control!.count, 1)
  assert.equal(result.analysis!.control!.items[0]!.issue_id, done.id)
  assert.equal((await drill(ivan, result, 'CONTROL')).statusCode, 404)
  assert.equal((await drill(anna, result, 'CONTROL')).json().data[0].key, done.key)
  const flow = await ok(anna, 'FLOW', source)
  assert.deepEqual(
    flow.analysis!.flow!.days.map((d) => d.counts),
    [
      [0, 0, 0, 0],
      [0, 1, 1, 0],
    ],
  )
  const selected = await ok(anna, 'FLOW', { ...source, filters: { jql: 'summary ~ "Поставка"' } })
  assert.deepEqual(selected.analysis!.flow!.days.at(-1)!.counts, [0, 0, 1, 0])
  for (const query of [source, { ...source, settings: { column_ids: [randomUUID()] } }, { settings }]) {
    assert.equal((await run(anna, 'CONTROL', query)).statusCode, 422)
  }
})
test('P5-05 AC-P5-03: epic and FIX membership are reconstructed independently and a short history is explicit', async (t) => {
  const { anna, add, epic, board } = await setup(t)
  const parent = await add('Платёж', null, { type_id: epic })
  const a = await add('В работе', 3.5, { parent_id: parent.id })
  const b = await add('Проверено', 5.75, { parent_id: parent.id })
  await finish(anna, b)
  const release = await anna.send(project + '/releases', post({ name: 'Декабрь' }))
  assert.equal(release.statusCode, 201, release.body)
  const release_id = release.json().id
  const update = await anna.send('/issues/' + a.id + '/releases', {
    method: 'PUT',
    version: 1,
    body: { fix_ids: [release_id], affects_ids: [] },
  })
  assert.equal(update.statusCode, 200, update.body)
  const source = { unit: 'POINTS' as const, settings: { epic_id: parent.id } }
  const goal = await ok(anna, 'EPIC', source)
  assert.equal(goal.series[0]!.name, parent.summary)
  assert.equal(goal.totals!.scope, 9.25)
  assert.equal(goal.totals!.done, 5.75)
  assert.equal(goal.analysis!.forecast!.remaining, 3.5)
  assert.equal(goal.analysis!.forecast!.reason, 'SHORT_HISTORY')
  assert.equal((await drill(anna, goal, 'DONE')).json().data[0].id, b.id)
  const version = await ok(anna, 'RELEASE', { unit: 'POINTS', settings: { release_id } })
  assert.equal(version.series[0]!.name, 'Декабрь')
  assert.equal(version.totals!.scope, 3.5)
  assert.equal((await drill(anna, version, 'REMAINING')).json().data[0].id, a.id)
  const move = await anna.send('/issues/' + a.id, patch({ parent_id: null, points: 9 }, 2))
  assert.equal(move.statusCode, 200, move.body)
  const later = await ok(anna, 'EPIC', source)
  assert.equal(later.analysis!.forecast!.remaining_weeks, 0)
  assert.equal(later.series[0]!.counts.REMOVED, 1)
  assert.equal((await ok(anna, 'RELEASE', { unit: 'POINTS', settings: { release_id } })).totals!.scope, 9)
  for (const kind of ['EPIC', 'RELEASE'] as const) assert.equal((await run(anna, kind)).statusCode, 422)
  assert.equal((await run(anna, 'EPIC', { source_type: 'BOARD', source_id: board })).statusCode, 422)
  assert.equal((await run(anna, 'EPIC', { settings: { epic_id: a.id } })).statusCode, 404)
  assert.equal((await run(anna, 'RELEASE', { settings: { release_id: randomUUID() } })).statusCode, 404)
})
test('P5-06: queue workload respects the working date, soft deletion, authorship, unassigned tasks and changes to remaining time', async (t) => {
  const { anna, ivan, add } = await setup(t)
  const task = await add('Трудозатраты', 3, {
    assignee_id: smoke.ivan,
    remaining_seconds: 4000,
    original_seconds: 4800,
  })
  const url = '/issues/' + task.id
  const data = {
    started_at: new Date(Date.now() - 3600000).toISOString(),
    seconds: 600,
    remaining_mode: 'AUTO',
  }
  const logged = await ivan.send(url + '/worklogs', post(data, 1))
  assert.equal(logged.statusCode, 201, logged.body)
  const extra = await ivan.send(url + '/worklogs', post(data, 2))
  assert.equal(extra.statusCode, 201, extra.body)
  assert.equal(
    (
      await ivan.send('/worklogs/' + extra.json().id + '?remaining_mode=KEEP', {
        method: 'DELETE',
        version: 1,
      })
    ).statusCode,
    200,
  )
  assert.equal((await anna.send(url, patch({ assignee_id: smoke.anna }, 4))).statusCode, 200)
  await finish(anna, await add('Готово'))
  await add('Без исполнителя')
  const result = await ok(anna, 'QUEUE')
  const q = result.analysis!.queue!
  assert.equal(q.open.count, 2)
  assert.equal(q.resolved.count, 1)
  assert.equal(q.days.at(-1)!.completed, 1)
  assert.equal(q.days.at(-1)!.created, 3)
  assert.equal(q.workload.find((w) => w.user_id === smoke.ivan)!.logged_seconds, 600)
  assert.equal(q.workload.find((w) => w.user_id === smoke.anna)!.remaining_seconds, 2800)
  assert.equal(q.workload.find((w) => w.user_id === null)!.count, 1)
  assert.equal((await drill(anna, result, 'OPEN')).json().data.length, 2)
  assert.equal((await drill(anna, result, 'RESOLVED')).json().data.length, 1)
})
test('P5-07 P4-06: delivery metric parameters and custom widgets are validated before queries reach the grouping engine', async (t) => {
  const { anna, add } = await setup(t)
  assert.equal((await run(anna, 'DELIVERY')).statusCode, 422)
  assert.equal((await run(anna, 'DELIVERY', { filters: { jql: 'status=TODO' } })).statusCode, 422)
  const received = await ok(anna, 'DELIVERY', { settings: { service: 'shop', environment: 'production' } })
  assert.deepEqual(received.analysis!.delivery, {
    deployments: 0,
    frequency_per_week: 0,
    median_seconds: null,
    omitted: 0,
    delivered: 0,
  })
  const a = await add('Номер один', 3.15, { labels: ['UI', 'API'], due_date: yesterday })
  await add('Номер два', 4.15, { labels: ['API'] })
  const charts = await ok(anna, 'CUSTOM', {
    settings: { metric: 'SUM_POINTS', group_fields: ['STATUS', 'LABEL'], period: 'UPDATED' },
  })
  const grouped = charts.analysis!.custom!
  assert.equal(grouped.total, 7.3)
  assert.deepEqual(grouped.segments.map((s) => s.value).sort(), [3.15, 7.3])
  assert.deepEqual(charts.warnings, ['MULTIVALUED'])
  const ui = grouped.segments.find((s) => s.labels.includes('UI'))!
  assert.equal((await drill(anna, charts, ui.segment)).json().data[0].id, a.id)
  assert.equal((await drill(anna, charts, 'ALL')).json().data.length, 2)
  assert.equal(grouped.recent.length, 2)
  assert.equal(
    (await ok(anna, 'CUSTOM', { settings: { overdue: true, period: 'CREATED' } })).analysis!.custom!.count,
    1,
  )
  for (const field of [
    'PROJECT',
    'TYPE',
    'PRIORITY',
    'ASSIGNEE',
    'REPORTER',
    'COMPONENT',
    'FIX',
    'CREATED',
    'UPDATED',
    'DUE',
  ] as const) {
    const r = await ok(anna, 'CUSTOM', { settings: { group_fields: [field] } })
    assert.equal(
      r.analysis!.custom!.segments.reduce((n, b) => n + b.count, 0),
      2,
    )
  }
  assert.equal(
    (await run(anna, 'CUSTOM', { settings: { group_fields: ['STATUS', 'STATUS'] } })).statusCode,
    422,
  )
})
