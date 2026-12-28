import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { smoke } from '../fixtures/api.js'
import { path, run, confirm } from '../fixtures/batches.js'
import { post, call } from '../fixtures/service-wire.js'
import { grantPlan } from '../fixtures/portfolio.js'
import { workFixture, inspect, review } from '../fixtures/portfolio-work.js'

test('S4-06 W5-02: сопоставление, обязательная резолюция, два независимых предпросмотра и запрет повторной привязки ключа', async (t) => {
  const f = await workFixture(t)
  const a = f.input.statuses[0]!,
    b = f.input.statuses[1]!
  const before = await f.counts()
  const bad = await f.preview({ ...f.input, statuses: [{ external: b.external, target_id: b.target_id }] })
  assert.deepEqual(
    bad.data.map((r) => r.error_code),
    ['MAPPING_REQUIRED', 'RESOLUTION_REQUIRED'],
  )
  const disallowed = await f.preview({
    ...f.input,
    statuses: [{ ...a, resolution_id: b.resolution_id }, b],
    teams: [f.input.teams[0]!, { external: 'Payments', target_id: randomUUID() }],
  })
  assert.deepEqual(
    disallowed.data.map((r) => r.error_code),
    ['UNAVAILABLE', 'NOT_FOUND'],
  )
  assert.equal((await f.anna.send(run(bad), confirm())).statusCode, 409)
  assert.deepEqual(await f.counts(), before)
  const first = await f.preview()
  const competing = await f.preview()
  const applied = await f.apply(first)
  assert.equal(applied.succeeded, 2)
  const next = await f.apply(competing)
  assert.deepEqual(
    next.data.map((r) => r.error_code),
    ['MAPPING_CHANGED', 'MAPPING_CHANGED'],
  )
  const invalid = await f.preview({ ...f.input, file: f.jira.file.replace('319', '499') })
  assert.equal(invalid.data[0]?.error_code, 'MAPPING_CHANGED')
  assert.equal((await f.counts()).work, 2)
  const other = await f.apply(await f.preview({ ...f.input, origin: 'other' }))
  assert.equal(other.succeeded, 2)
  assert.notEqual(other.data[0]?.issue_id, applied.data[0]?.issue_id)
  assert.equal((await f.counts()).work, 4)
})

test('S4-06 B1-03: повторные проверки доступа после просмотра и после запуска фонового импорта', async (t) => {
  const f = await workFixture(t)
  const { anna, ivan } = f
  const before = await f.counts()
  assert.equal((await ivan.send(inspect, post(f.azure))).statusCode, 403)
  assert.equal((await ivan.send(review, post(f.other))).statusCode, 403)
  const check = await f.preview(f.other)
  assert.equal((await ivan.send(path(check))).statusCode, 404)
  assert.equal((await ivan.send(run(check), confirm())).statusCode, 404)
  const pending = await f.preview()
  const job = await f.execute(pending)
  await grantPlan(anna, [], 2)
  assert.equal((await anna.send(path(check))).statusCode, 403)
  assert.equal((await anna.send(run(check), confirm())).statusCode, 403)
  for (let n = 0; n < pending.pending; n++) await f.tick()
  assert.equal((await anna.send(job)).json().state, 'FAILED')
  assert.deepEqual(await f.counts(), before)
})

test('S4-06 W5-04: общий реестр Jira между обычным импортом и портфелем, архив нельзя скопировать заново', async (t) => {
  const f = await workFixture(t)
  const jira = {
    source: 'JIRA',
    origin: f.jira.origin,
    project_id: f.info.id,
    default_type_id: f.epic,
    file: JSON.stringify({ issues: [{ key: 'DEL-31', fields: { summary: 'Задача из миграции' } }] }),
  }
  const initial = await f.apply(await f.plan(jira, f.anna, '/imports/preview'))
  assert.equal(initial.succeeded, 1, JSON.stringify(initial.data))
  const id = initial.data[0]!.issue_id!
  const preview = await f.preview()
  assert.equal(preview.data[0]!.issue_id, id)
  assert.equal(preview.data[0]!.preview?.after.work_action, 'KEEP')
  await f.apply(preview)
  assert.equal((await f.issue(id)).summary, 'Задача из миграции')
  const updated = await f.apply(await f.preview({ ...f.input, update_existing: true }))
  assert.equal(updated.succeeded, 2, JSON.stringify(updated.data))
  assert.equal((await f.issue(id)).summary, 'Доставка ко времени')
  const archived = await f.issue(id)
  await call(f.anna, '/issues/' + id + '/archive', post({}, archived.version))
  const blocked = await f.preview()
  assert.equal(blocked.data[0]!.error_code, 'NOT_FOUND')
  assert.equal(blocked.data[0]!.preview, null)
  assert.equal(blocked.data[0]!.issue_id, null)
  assert.ok(!JSON.stringify(blocked.data[0]).includes(archived.summary))
  assert.equal((await f.counts()).mappings, 2)
  assert.equal((await f.counts(smoke.south)).mappings, 0)
})
