import assert from 'node:assert/strict'
import pg from 'pg'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import { smoke } from '../fixtures/api.js'
import { batchFixture, selection, preview, confirm, run } from '../fixtures/batches.js'
import { project, post, patch, members, dates } from '../fixtures/sprints.js'

const byKey = (r: { key: string }) => '/issues/by-key/' + r.key
const move = (pick: ReturnType<typeof selection>, parameters: unknown) => ({
  operation: 'MOVE',
  selection: pick,
  parameters,
})
async function setup(t: TestContext) {
  const f = await batchFixture(t)
  const { anna, info } = f
  const create = async (url: string, body: unknown) => {
    const res = await anna.send(url, post(body))
    assert.equal(res.statusCode, 201, res.body)
    return res.json<{ id: string }>().id
  }
  const project_id = await create('/projects', {
    key: 'TEAM',
    name: 'Второй проект',
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const dest = '/projects/' + project_id
  const team = await anna.send(dest + '/members', {
    method: 'PUT',
    version: 1,
    body: {
      members: [
        { user_id: smoke.anna, role: 'project_admin' },
        { user_id: smoke.ivan, role: 'member' },
      ],
    },
  })
  assert.equal(team.statusCode, 200, team.body)
  const target = (await anna.send(dest)).json<ProjectDetail>()
  const map = (rows: { code: string; id: string }[], other: { code: string; id: string }[]) =>
    Object.fromEntries(rows.map((r) => [r.id, other.find((x) => x.code === r.code)!.id]))
  const params = {
    project_id,
    type_map: map(info.types, target.types),
    status_map: map(info.statuses, target.statuses),
  }
  const level = (url: string, name: string, broad = false) =>
    create(url + '/security-levels', {
      name,
      members: [{ role: 'project_admin' }, ...(broad ? [{ role: 'member' }] : [])],
    })
  return { ...f, create, project_id, dest, target, params, level }
}

test('W1-08 W5-01 W5-02 AC-W5-02: a parent and two children move atomically with no audience expansion, old links resolve by current access', async (t) => {
  const { anna, ivan, plan, execute, get, tick, add, child, params, dest, level } = await setup(t)
  const old = await level(project, 'Бухгалтерия')
  const broad = await level(dest, 'Бухгалтерия', true)
  const tight = await level(dest, 'Финансы')
  const root = await add('Новая отчётность', null, { security_level_id: old })
  const extra = { type_id: child, parent_id: root.id }
  const a = await add('Банк', null, extra),
    b = await add('Реестр', null, extra)
  const all = [root, a, b]
  const hints = (await anna.send('/batches/options', post(selection(root)))).json()
  assert.equal(hints.move.types.length, 2)
  assert.deepEqual(hints.move.levels, [{ id: old, name: 'Бухгалтерия' }])
  const blocked = await plan(move(selection(root), params))
  assert.equal(blocked.data[0]?.error_code, 'SECURITY_MAPPING_REQUIRED')
  assert.equal((await anna.send(run(blocked), confirm())).statusCode, 409)
  const wider = await plan(move(selection(root), { ...params, security_map: { [old]: broad } }))
  assert.equal(wider.data[0]?.error_code, 'READERS_WOULD_EXPAND')
  for (const item of all) assert.equal((await anna.send(byKey(item))).json().key, item.key)
  const valid = await plan(move(selection(b, root), { ...params, security_map: { [old]: tight } }))
  assert.equal(valid.pending, 3, JSON.stringify(valid))
  assert.equal(new Set(valid.data.map((r) => r.group_id)).size, 1)
  assert.ok(valid.data.every((r) => r.preview?.access_change === 'RESTRICTED'))
  await execute(valid)
  await tick()
  const report = await get(valid)
  assert.equal(report.succeeded, 3, JSON.stringify(report))
  for (const [index, item] of all.entries()) {
    const response = await anna.send(byKey(item))
    assert.equal(response.statusCode, 200, response.body)
    const next = response.json<IssueDetail>()
    assert.equal(next.id, item.id)
    assert.equal(next.key, 'TEAM-' + (index + 1))
    assert.equal(next.parent_id, item.parent_id)
    assert.equal(next.version, 2)
    assert.equal(next.security_level_id, tight)
    assert.equal((await anna.send(byKey(next))).json().id, item.id)
    for (const url of [byKey(item), byKey(next), '/issues/' + item.id])
      assert.equal((await ivan.send(url)).statusCode, 404)
  }
})

test('W1-08 W5-02: stale child, a new dependency, open sprint and unlinked epic prevent a partial move', async (t) => {
  const { anna, ivan, plan, execute, get, tick, add, child, epic, params, board, create } = await setup(t)
  const root = await add('Расчёт')
  const childData = { type_id: child, parent_id: root.id }
  const a = await add('Этап', null, childData)
  const input = move(selection(root), params)
  assert.equal((await plan(input, ivan)).data[0]?.error_code, 'FORBIDDEN')
  const stale = await plan(input)
  assert.equal((await anna.send('/issues/' + a.id, patch({ summary: 'Изменили' }))).statusCode, 200)
  await execute(stale)
  await tick()
  assert.deepEqual(
    (await get(stale)).data.map((x) => x.error_code),
    ['STALE_VERSION', 'PARENT_FAILED'],
  )
  const added = await plan(input)
  await add('Дополнительный этап', null, childData)
  await execute(added)
  await tick()
  assert.equal((await get(added)).data[0]?.error_code, 'STALE_VERSION')
  assert.equal((await anna.send(byKey(root))).json().key, root.key)
  const sprint = await create('/sprints', { name: 'Разработка', board_id: board, ...dates })
  const join = await anna.send('/sprints/' + sprint + '/members', members([root.id]))
  assert.equal(join.statusCode, 200, join.body)
  assert.equal((await plan(input)).data[0]?.error_code, 'REMOVE_FROM_SPRINT')
  const parent = await add('Продукт', null, { type_id: epic })
  const task = await add('Функция', null, { parent_id: parent.id })
  assert.equal((await plan(move(selection(parent), params))).data[0]?.error_code, 'REPARENT_CHILDREN')
  assert.equal((await plan(move(selection(task), params))).data[0]?.error_code, 'PARENT_MAPPING_REQUIRED')
  const detach = await plan(move(selection(task), { ...params, parent_id: null }))
  await execute(detach)
  await tick()
  assert.equal((await anna.send(byKey(task))).json().parent_id, null)
})

test('W1-08 W5-02: explicit field losses and project-specific component and release mappings, immutable published FIX', async (t) => {
  const { anna, plan, execute, get, tick, add, params, dest, create } = await setup(t)
  const old = await create(project + '/components', { name: 'Портал' })
  const ignored = await create(project + '/components', { name: 'Старый' })
  const component = await create(dest + '/components', { name: 'Клиент' })
  const release = await create(project + '/releases', { name: 'Бета' })
  const next = await create(dest + '/releases', { name: 'Первая' })
  const task = await add('Проверка', null, { component_ids: [old, ignored], labels: ['Готово'] })
  const linked = await anna.send('/issues/' + task.id + '/releases', {
    method: 'PUT',
    version: 1,
    key: randomUUID(),
    body: { fix_ids: [release], affects_ids: [release] },
  })
  assert.equal(linked.statusCode, 200, linked.body)
  const pick = selection(linked.json<IssueDetail>())
  const options = (await anna.send('/batches/options', post(pick))).json()
  assert.equal(options.move.components.length, 2)
  assert.deepEqual(options.move.releases, [{ id: release, name: 'Бета' }])
  assert.equal((await plan(move(pick, params))).data[0]?.error_code, 'MAPPING_REQUIRED')
  const input = move(pick, {
    ...params,
    component_map: { [old]: component, [ignored]: null },
    release_map: { [release]: next },
  })
  const p = await plan(input)
  assert.deepEqual(p.data[0]?.preview?.lost_fields, ['Старый'])
  await execute(p)
  await tick()
  const report = await get(p)
  assert.equal(report.succeeded, 1, JSON.stringify(report))
  const changed = (await anna.send(byKey(task))).json<IssueDetail>()
  assert.deepEqual(changed.labels, ['Готово'])
  assert.equal(changed.components[0]?.id, component)
  assert.equal(changed.releases.fix[0]?.id, next)
  assert.equal(changed.releases.affects[0]?.id, next)
  assert.equal(
    (await anna.send(preview, post(move(selection(changed), params)))).json().data[0].error_code,
    'SAME_PROJECT',
  )
})

test('W1-08: a released FIX returns 409 and proposes a clone before materializing the move', async (t) => {
  const { anna, add, params, create } = await setup(t)
  const release = await create(project + '/releases', { name: 'Продукт' })
  const path = '/releases/' + release
  const task = await add('Стабильная версия')
  const linked = await anna.send('/issues/' + task.id + '/releases', {
    method: 'PUT',
    version: 1,
    key: randomUUID(),
    body: { fix_ids: [release], affects_ids: [] },
  })
  assert.equal(linked.statusCode, 200, linked.body)
  const ready = (await anna.send(path + '/readiness')).json()
  const publish = await anna.send(
    path + '/publish',
    post(
      {
        open_policy: 'KEEP',
        preview_token: ready.preview_token,
        acknowledged_ids: ready.warnings.map((w: { id: string }) => w.id),
        reason: 'Запланировано позднее',
      },
      2,
    ),
  )
  assert.equal(publish.statusCode, 200, publish.body)
  const res = await anna.send(preview, post(move(selection(linked.json<IssueDetail>()), params)))
  assert.equal(res.statusCode, 409, res.body)
  assert.match(res.body, /CLONE_RELEASED_FIX/)
  assert.equal((await anna.send(byKey(task))).json().key, task.key)
})

test('W1-08 W5-02: custom fields survive explicit mapping, dropping values is previewed and duplicate targets are rejected', async (t) => {
  const { anna, ivan, plan, execute, tick, get, add, params, create, dest } = await setup(t)
  const screens = ['CREATE', 'VIEW', 'EDIT'].map((operation, position) => ({
    operation,
    position,
    required: false,
  }))
  const field = (path: string, name: string, kind = 'TEXT') =>
    create(path + '/fields', {
      name,
      kind,
      options: [],
      contexts: [{ project_id: null, type_id: null, default_value: null, screens }],
      read_roles: ['project_admin'],
      write_roles: ['project_admin'],
    })
  const source = await field(project, 'Счёт')
  const discarded = await field(project, 'Отменено')
  const target = await field(dest, 'Номер счёта')
  const task = await add('Выписка', null, {
    custom_fields: { [source]: 'ООО Пример', [discarded]: 'Отмена' },
  })
  const pick = selection(task)
  const old = (await anna.send('/batches/options', post(pick))).json()
  assert.equal(old.move.fields.length, 2)
  assert.equal((await ivan.send('/batches/options', post(pick))).json().move, null)
  const missing = await plan(move(pick, params))
  assert.equal(missing.data[0]?.error_code, 'MAPPING_REQUIRED')
  const duplicate = await plan(
    move(pick, { ...params, field_map: { [source]: target, [discarded]: target } }),
  )
  assert.equal(duplicate.data[0]?.error_code, 'DUPLICATE_MAPPING')
  const p = await plan(move(pick, { ...params, field_map: { [source]: target, [discarded]: null } }))
  assert.deepEqual(p.data[0]?.preview?.lost_fields, ['Отменено'])
  assert.equal(p.data[0]?.preview?.after['cf[' + target + ']'], 'ООО Пример')
  await execute(p)
  await tick()
  assert.equal((await get(p)).succeeded, 1)
  const changed = (await anna.send(byKey(task))).json<IssueDetail>()
  assert.deepEqual(
    changed.custom_fields.map((r) => [r.id, r.value]),
    [[target, 'ООО Пример']],
  )
  assert.ok(!(await ivan.send(byKey(task))).body.includes('ООО Пример'))
})

test('W1-08 W5-02: interruption while writing the last child rolls back the family, aliases and number allocation', async (t) => {
  const { anna, add, child, adminUrl, plan, params, execute, get, tick } = await setup(t)
  const root = await add('Корневая')
  const first = await add('Первая', null, { type_id: child, parent_id: root.id })
  const last = await add('Стоп', null, { type_id: child, parent_id: root.id })
  const p = await plan(move(selection(root), params))
  const job = await execute(p)
  const admin = new pg.Client({ connectionString: adminUrl })
  await admin.connect()
  try {
    await admin.query(`CREATE FUNCTION reject_last() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'write interrupted'; END $$;
    CREATE TRIGGER reject_last BEFORE UPDATE OF project_id ON public.issues FOR EACH ROW WHEN (old.summary='Стоп') EXECUTE FUNCTION reject_last()`)
    await tick()
    await admin.query('DROP TRIGGER reject_last ON public.issues')
  } finally {
    await admin.end()
  }
  const failed = (await anna.send(job)).json()
  assert.equal(failed.state, 'FAILED')
  assert.equal((await get(p)).pending, 3)
  for (const task of [root, first, last]) {
    const original = (await anna.send(byKey(task))).json()
    assert.equal(original.key, task.key)
    assert.equal(original.version, 1)
  }
  assert.equal((await anna.send('/issues/by-key/TEAM-1')).statusCode, 404)
  assert.equal((await anna.send(job + '/retry', post({}, failed.version))).statusCode, 200)
  await tick()
  assert.equal((await get(p)).succeeded, 3)
  assert.equal((await anna.send(byKey(root))).json().key, 'TEAM-1')
})
