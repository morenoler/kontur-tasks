import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sql } from 'kysely'
import { sources } from '../../packages/contracts/src/source-import.js'
import { batchFixture } from '../fixtures/batches.js'
import { withTenant } from '../../packages/db/src/index.js'
import { smoke } from '../fixtures/api.js'
import { post, patch } from '../fixtures/sprints.js'
import { smokeProjects } from '../../packages/db/src/seed-projects.js'
import type { BatchPage } from '../../packages/contracts/src/batches.js'

const route = '/imports/preview'
const file = (source: string) =>
  readFileSync('tests/fixtures/imports/' + source.toLowerCase() + '.json', 'utf8')

test('AC-W5-04 W5-04 W5-03: importing each of six archives twice keeps issue and hierarchy IDs and reports unknown fields before approval', async (t) => {
  const { anna, db, plan, info, child, execute, tick, get } = await batchFixture(t)
  const finish = async (batch: BatchPage) => {
    const job = await execute(batch)
    for (let i = 0; i < batch.pending; i++) await tick()
    const result = await get(batch)
    assert.equal(result.succeeded, 2, JSON.stringify(result))
    assert.equal((await anna.send(job)).json().state, 'SUCCEEDED')
    return result.data.map((r) => r.issue_id!)
  }
  for (const source of sources) {
    const req = {
      project_id: info.id,
      source,
      file: file(source),
      default_type_id: smokeProjects.bug,
      subtask_type_id: child,
    }
    const preview = await plan(req, anna, route)
    assert.equal(preview.pending, 2, JSON.stringify(preview))
    const { field_report, ...legacy } = preview.source_report!
    assert.ok(field_report)
    assert.deepEqual(legacy, {
      source,
      origin: 'default',
      existing: 0,
      unmapped_fields: ['importance'],
      unmapped_values: [],
    })
    assert.ok(
      field_report.some(
        (f) => f.field === 'importance' && f.target === null && f.status === 'SKIPPED' && f.count === 1,
      ),
    )
    assert.ok(field_report.some((f) => f.target === 'external_id' && f.status === 'MAPPED' && f.count === 2))
    assert.ok(field_report.some((f) => f.target === 'summary' && f.count === 2))
    if (source === 'JIRA') {
      assert.ok(field_report.some((f) => f.target === 'summary' && f.status === 'IMPORTED'))
      assert.ok(field_report.some((f) => f.target === 'due_date' && f.status === 'MAPPED'))
    }
    assert.equal(preview.data[0]?.preview?.after.parent_row, 2)
    assert.equal(preview.data[1]?.preview?.after.due_date, '2027-07-14')
    assert.ok(preview.data.every((x) => !x.issue_id))
    const [leaf, parent] = await finish(preview)
    const issue = await anna.send('/issues/' + leaf)
    assert.equal(issue.json().parent_id, parent, source)
    const update = await anna.send(
      '/issues/' + leaf,
      patch({ summary: 'Моя правка · ' + source }, issue.json().version),
    )
    assert.equal(update.statusCode, 200)
    const again = await plan(req, anna, route)
    assert.equal(again.source_report?.existing, 2)
    assert.deepEqual(await finish(again), [leaf, parent])
    const preserved = (await anna.send('/issues/' + leaf)).json()
    assert.equal(preserved.summary, 'Моя правка · ' + source)
    assert.equal(preserved.version, update.json().version)
  }
  for (const [tenant, count] of [
    [smoke.north, 12],
    [smoke.south, 0],
  ] as const) {
    const result = await withTenant(db, tenant, (tx) =>
      sql<{ n: number; children: number }>`select count(*)::int n,count(i.parent_id)::int children
      from public.import_mappings m join public.issues i on i.id=m.issue_id`.execute(tx),
    )
    assert.deepEqual(result.rows[0], { n: count, children: count / 2 })
  }
})

test('W5-04 AC-W5-04: mapping failures, deliberate omission, revocation and simultaneous independent previews', async (t) => {
  const { anna, ivan, info, child, plan, execute, tick, get } = await batchFixture(t)
  const options = {
    project_id: info.id,
    source: 'ASANA',
    file: JSON.stringify([
      { gid: '1', name: 'Вёрстка', assignee: { name: 'Никто' }, status: 'Started', type: 'Task-X' },
    ]),
    default_type_id: smokeProjects.bug,
    subtask_type_id: child,
  }
  const bad = await plan(options, anna, route)
  assert.equal(bad.failed, 1)
  assert.deepEqual(
    bad.source_report?.unmapped_values.map((v) => v.field),
    ['type', 'status', 'assignee'],
  )
  const request = {
    ...options,
    mapping: {
      types: { 'Task-X': smokeProjects.bug },
      statuses: { Started: null },
      assignees: { Никто: null },
    },
  }
  const first = await plan(request, anna, route)
  const second = await plan(request, anna, route)
  assert.equal(first.pending, 1)
  assert.deepEqual(first.source_report?.unmapped_values, [])
  const fields = first.source_report!.field_report!
  assert.ok(fields.some((f) => f.field === 'type' && f.status === 'MAPPED'))
  for (const field of ['status', 'assignee'])
    assert.ok(fields.some((f) => f.field === field && f.status === 'SKIPPED'))
  assert.ok(!JSON.stringify(fields).includes('Никто'))
  assert.equal((await ivan.send('/batches/' + first.id)).statusCode, 404)
  await execute(first)
  await tick()
  await execute(second)
  await tick()
  assert.equal((await get(second)).data[0]!.error_code, 'MAPPING_CHANGED')
  const newSite = await plan({ ...request, origin: 'Агентство' }, anna, route)
  assert.equal(newSite.source_report?.existing, 0)
  for (const raw of [
    '{}',
    '[{"name":"a","gid":"1","parent":{"gid":"999"}}]',
    '[{"gid":1,"name":"1"},{"gid":1,"name":"2"}]',
  ]) {
    assert.equal((await anna.send(route, post({ ...request, file: raw }))).statusCode, 422)
  }
})
