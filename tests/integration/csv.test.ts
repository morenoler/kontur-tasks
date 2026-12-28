import { runJobBatch } from '../../apps/worker/src/jobs.js'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import type { BatchPage } from '../../packages/contracts/src/batches.js'
import { smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import { smoke } from '../fixtures/api.js'
import { batchFixture, confirm, run } from '../fixtures/batches.js'
import { post, patch, project } from '../fixtures/sprints.js'

const route = '/imports/preview'
const file = (csv: string, options: Record<string, unknown> = {}) => ({
  csv,
  project_id: smokeProjects.north,
  delimiter: ';',
  mode: 'CREATE',
  default_type_id: smokeProjects.bug,
  mapping: { key: 'Ключ', summary: 'Название' },
  ...options,
})
const mapping = {
  external_id: 'ИД',
  parent_external_id: 'Родитель',
  type: 'Тип',
  summary: 'Название',
  description: 'Описание',
}
const title = 'ИД;Родитель;Тип;Название;Описание\n'
async function setup(t: TestContext) {
  const f = await batchFixture(t)
  const { anna, plan, tick, get, execute } = f
  const upload = (input: unknown, user = anna) => plan(input, user, route)
  const issue = async (p: BatchPage, index: number) => {
    const response = await anna.send('/issues/' + p.data[index]!.issue_id)
    assert.equal(response.statusCode, 200, response.body)
    return response.json<IssueDetail>()
  }
  const finish = async (p: BatchPage) => {
    const job = await execute(p)
    for (let i = 0; i < p.pending; i++) await tick()
    return { job: (await anna.send(job)).json(), report: await get(p) }
  }
  const type = (id: string) => f.info.types.find((r) => r.id === id)!.code
  return { ...f, upload, issue, finish, sub: type(f.child), top: type(f.epic) }
}

test('W5-03 AC-W5-03: UTF-8 child before parent, preview has no writes, stable numbering and idempotent confirmation', async (t) => {
  const { anna, sub, top, upload, issue, get, execute, tick } = await setup(t)
  const input = file(
    '\uFEFF' +
      title +
      `3;2;${sub};Сборка;"Два; слова\n""строка"""\n2;1;BUG;Продукт;Карта\n1;;${top};Новый проект;\n`,
    { mapping },
  )
  const p = await upload(input)
  assert.equal(p.pending, 3, JSON.stringify(p))
  assert.equal(p.operation, 'IMPORT')
  assert.equal(p.data[0]?.preview?.after.parent_row, 2)
  assert.equal(p.data[0]?.preview?.after.description, 'Два; слова\n"строка"')
  assert.ok(p.data.every((r) => r.issue_id === null))
  assert.equal((await anna.send('/issues/by-key/SHOP-42')).statusCode, 404)
  const job = await execute(p)
  await tick()
  const partial = await get(p)
  assert.deepEqual(
    partial.data.map((r) => r.state),
    ['PENDING', 'PENDING', 'SUCCEEDED'],
  )
  assert.equal(partial.data[2]!.key, 'SHOP-42')
  await tick()
  await tick()
  const done = await get(p)
  assert.equal(done.succeeded, 3, JSON.stringify(done))
  assert.deepEqual(
    done.data.map((r) => r.key),
    ['SHOP-44', 'SHOP-43', 'SHOP-42'],
  )
  const a = await issue(done, 0),
    b = await issue(done, 1),
    c = await issue(done, 2)
  assert.equal(a.parent_id, b.id)
  assert.equal(b.parent_id, c.id)
  assert.equal(a.description, 'Два; слова\n"строка"')
  assert.equal(await execute(p), job)
  assert.equal(await tick(), 0)
  assert.equal((await anna.send('/issues/by-key/SHOP-45')).statusCode, 404)
})

test('W5-03 AC-W5-03: malformed, cyclic, missing, duplicate and unbound data never writes a plan or issue', async (t) => {
  const { anna, db, grants } = await setup(t)
  for (const [row, code] of [
    ['1;2;BUG;Первая;\n2;1;BUG;Вторая;', 'PARENT_CYCLE'],
    ['1;3;BUG;Задача;', 'PARENT_MISSING'],
    ['1;;BUG;Первая;\n1;;BUG;Вторая;', 'DUPLICATE_ID'],
    ['1;2;"BUG;Ошибка;', 'QUOTING'],
    ['1;;BUG;Пропуск', 'COLUMN_COUNT'],
  ] as const) {
    const res = await anna.send(route, post(file(title + row, { mapping })))
    assert.equal(res.statusCode, 422, res.body)
    assert.equal(res.json().errors[0].code, code)
  }
  assert.equal((await anna.send(route, post(file('Колонка\n1')))).statusCode, 422)
  await grants([], 2)
  assert.equal((await anna.send(route, post(file('Ключ;Название\n;Запрос')))).statusCode, 403)
  await withTenant(db, smoke.north, async (tx) => {
    assert.equal((await tx.selectFrom('batch_plans').select('id').execute()).length, 0)
    assert.equal((await tx.selectFrom('issues').select('id').execute()).length, 0)
  })
})

test('W5-03: CREATE, UPSERT, explicit allocation for unknown keys, inaccessible matches, input validation and preflight skips', async (t) => {
  const { anna, ivan, add, upload, finish, issue, sub } = await setup(t)
  const original = await add('Исходная')
  const csv = 'Ключ;Название\n' + original.key + ';Исправленная\n;Новая\nOTHER-20;Чужой номер'
  const create = await upload(file(csv))
  assert.equal(create.data[0]?.error_code, 'KEY_EXISTS')
  const upsert = await upload(file(csv, { mode: 'UPSERT' }))
  assert.equal(upsert.data[0]?.preview?.before.summary, 'Исходная')
  assert.equal(upsert.data[2]?.error_code, 'UNKNOWN_KEY')
  const p = await upload(file(csv, { mode: 'UPSERT', create_unknown: true }))
  assert.equal(p.pending, 3)
  const { job, report } = await finish(p)
  assert.equal(job.state, 'SUCCEEDED', JSON.stringify(report))
  assert.equal((await issue(report, 0)).id, original.id)
  assert.equal((await issue(report, 0)).summary, 'Исправленная')
  assert.deepEqual(
    report.data.map((r) => r.key),
    [original.key, 'SHOP-43', 'SHOP-44'],
  )
  const secret = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Закрыто', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const hidden = await add('Скрыто', null, { security_level_id: secret.id })
  const denied = await upload(
    file('Ключ;Название\n' + hidden.key + ';Новый', { mode: 'UPSERT', create_unknown: true }),
    ivan,
  )
  assert.equal(denied.data[0]?.error_code, 'KEY_UNAVAILABLE')
  assert.ok(!JSON.stringify(denied).includes(hidden.id))
  assert.equal((await anna.send(run(denied), confirm())).statusCode, 404)
  assert.equal((await ivan.send(run(denied), confirm())).statusCode, 409)
  const bad = await upload(
    file(title + `1;2;${sub};Потомок;\n2;;BUG;;\n3;;Нет;Тип;\n4;;${sub};Без родителя;`, { mapping }),
  )
  assert.deepEqual(
    bad.data.map((r) => r.error_code),
    ['PARENT_FAILED', 'INVALID_SUMMARY', 'UNAVAILABLE_TYPE', 'REQUIRED'],
  )
  assert.equal(bad.skipped, 1)
})

test('W5-03 W5-02: stale parent skips all descendants and preserves unrelated changes', async (t) => {
  const { anna, ivan, add, top, sub, upload, finish, issue } = await setup(t)
  const root = await add('Эпик', null, { type_id: smokeProjects.bug })
  const header = 'Ключ;' + title
  const p = await upload(
    file(
      header +
        `;C;B;${sub};Проверить;\n;B;A;BUG;Разработать;\n${root.key};A;;BUG;Правка;\n;D;;${top};Отдельная;`,
      { mode: 'UPSERT', mapping: { ...mapping, key: 'Ключ' } },
    ),
  )
  // A BUG cannot have a BUG parent. Invalid subtrees are skipped in preview.
  assert.equal(p.data[1]?.error_code, 'INVALID_PARENT')
  assert.equal(p.data[0]?.error_code, 'PARENT_FAILED')
  const parent = await add('Направление', null, {
    type_id: (await anna.send(project)).json().types.find((r: { level: number }) => r.level === 1).id,
  })
  const valid = await upload(
    file(
      header +
        `;C;B;${sub};Проверить;\n;B;A;BUG;Разработать;\n${parent.key};A;;${top};Правка;\n;D;;${top};Отдельная;`,
      { mode: 'UPSERT', mapping: { ...mapping, key: 'Ключ' } },
    ),
  )
  assert.equal(valid.pending, 4, JSON.stringify(valid))
  assert.equal((await ivan.send('/issues/' + parent.id, patch({ summary: 'Изменён' }))).statusCode, 200)
  const { report, job } = await finish(valid)
  assert.equal(job.state, 'PARTIAL')
  assert.deepEqual(
    report.data.map((r) => r.state),
    ['SKIPPED', 'SKIPPED', 'FAILED', 'SUCCEEDED'],
  )
  assert.deepEqual(
    report.data.map((r) => r.error_code),
    ['PARENT_FAILED', 'PARENT_FAILED', 'STALE_VERSION', null],
  )
  assert.equal((await issue(report, 3)).summary, 'Отдельная')
})

test('W5-03 W5-02: typed data, keys reserved between preview and execution, access revoked before import', async (t) => {
  const { anna, ivan, upload, finish, issue, add, grants, execute, tick, get, info } = await setup(t)
  const columns = [
    'summary',
    'priority',
    'assignee',
    'start_date',
    'due_date',
    'points',
    'flagged',
    'labels',
    'original_seconds',
    'remaining_seconds',
  ]
  const csv =
    columns.join(';') +
    '\nСверка;NORMAL;' +
    info.members.find((r) => r.id === smoke.ivan)!.name +
    ';2027-03-08;2027-03-09;2,5;да;архив|учёт;3600;900\nОшибка;NORMAL;;;;abc;да;;;\nФлаг;NORMAL;;;;;иногда;;;'
  const mapped = await upload(file(csv, { mapping: Object.fromEntries(columns.map((s) => [s, s])) }))
  assert.deepEqual(
    mapped.data.map((r) => r.error_code),
    [null, 'INVALID_NUMBER', 'INVALID_BOOLEAN'],
  )
  const { report } = await finish(mapped)
  const first = await issue(report, 0)
  assert.equal(first.points, 2.5)
  assert.equal(first.assignee_id, smoke.ivan)
  assert.equal(first.flagged, true)
  assert.deepEqual([...first.labels].sort(), ['архив', 'учёт'])
  assert.equal(first.remaining_seconds, 900)
  const race = await upload(file('Ключ;Название\nSHOP-43;Входящая', { mode: 'UPSERT', create_unknown: true }))
  assert.equal((await add('Чужие изменения')).key, 'SHOP-43')
  assert.equal((await finish(race)).report.data[0]?.error_code, 'KEY_CHANGED')
  const blocked = await upload(file('Ключ;Название\n;Нельзя'), ivan)
  await execute(blocked, ivan)
  await grants([smoke.anna], 2)
  await tick()
  await grants(undefined, 3)
  assert.equal((await get(blocked, ivan)).data[0]?.error_code, 'FORBIDDEN')
  assert.equal((await anna.send('/issues/by-key/SHOP-44')).statusCode, 404)
})

test('W5-03: key-only references preserve the original parent version and permit a child to move only between equivalent audiences', async (t) => {
  const { anna, add, child, upload, finish, issue } = await setup(t)
  const first = await add('Первый'),
    second = await add('Второй')
  const a = await add('Раздел', null, { parent_id: first.id, type_id: child })
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Служебная', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const hidden = await add('Третий', null, { security_level_id: level.id })
  const choose = (parent: IssueDetail) =>
    upload(
      file('ИД;Родитель;Ключ\nA;B;' + a.key + '\nB;;' + parent.key, {
        mode: 'UPSERT',
        mapping: { external_id: 'ИД', parent_external_id: 'Родитель', key: 'Ключ' },
      }),
    )
  assert.equal((await choose(hidden)).data[0]?.error_code, 'SECURITY_CHANGE')
  const plan = await choose(second)
  assert.equal(plan.pending, 2, JSON.stringify(plan))
  const { report } = await finish(plan)
  assert.equal(report.succeeded, 2, JSON.stringify(report))
  assert.equal((await issue(report, 0)).parent_id, second.id)
  assert.equal((await issue(report, 1)).version, 1)
})

test('Q1-04 W5-03: ten thousand records, original line numbers, bounded bursts, on-commit counters, replay and cancellation', async (t) => {
  const { upload, execute, anna, get, db, issue } = await setup(t)
  const rows = Array.from({ length: 10000 }, (_, i) => 'Поставка ' + (i + 1))
  rows[9] = 'a'.repeat(256)
  const batch = await upload(file('Название\n' + rows.join('\n'), { mapping: { summary: 'Название' } }))
  assert.equal(batch.total, 10000)
  assert.equal(batch.failed, 1)
  assert.equal(batch.pending, 9999)
  assert.equal(batch.data[9]?.state, 'FAILED')
  assert.equal(batch.data[1]?.preview?.after.summary, rows[1])
  const url = await execute(batch)
  const run = (steps: number, signal?: AbortSignal) =>
    runJobBatch(db, { tenantId: smoke.north, steps, signal })
  await assert.rejects(run(0), RangeError)
  await assert.rejects(run(26), RangeError)
  assert.equal(await run(25, AbortSignal.abort()), 0)
  assert.equal(await run(20), 20)
  const progress = await get(batch)
  assert.equal(progress.pending, 9979)
  assert.equal(progress.succeeded, 20)
  assert.equal(progress.failed, 1)
  assert.equal((await issue(progress, 10)).summary, rows[10])
  assert.equal(await execute(batch), url)
  await withTenant(db, smoke.north, async (tx) => {
    const counters = await tx
      .selectFrom('batch_plans')
      .select(['import_total', 'import_success', 'import_pending', 'import_failed'])
      .where('id', '=', batch.id)
      .executeTakeFirstOrThrow()
    assert.deepEqual(counters, {
      import_total: 10000,
      import_success: 20,
      import_pending: 9979,
      import_failed: 1,
    })
    const last = await tx
      .selectFrom('batch_rows')
      .select(['row_number', 'execution_order'])
      .where('plan_id', '=', batch.id)
      .orderBy('row_number', 'desc')
      .executeTakeFirstOrThrow()
    assert.deepEqual(last, { row_number: 10000, execution_order: 10000 })
  })
  const before = (await anna.send(url)).json()
  assert.equal((await anna.send(url + '/cancel', post({}, before.version))).statusCode, 200)
  assert.equal(await run(20), 0)
  assert.equal((await get(batch)).succeeded, 20)
})
