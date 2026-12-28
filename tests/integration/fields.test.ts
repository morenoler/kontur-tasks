import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import type { FieldDefinition, DisplayField } from '../../packages/contracts/src/fields.js'

const project = '/projects/' + smokeProjects.north
const collection = project + '/fields'
const task = { type_id: smokeProjects.bug, summary: 'Согласовать заказ' }
const post = (body: unknown, version?: number) => ({ method: 'POST' as const, body, version })
const patch = (body: unknown, version = 1) => ({ method: 'PATCH' as const, body, version })
const all = ['CREATE', 'VIEW', 'EDIT', 'TRANSITION'].map((operation, i) => ({
  operation,
  position: i,
  required: false,
}))
const context = { project_id: null, type_id: null, default_value: null, screens: all }
const definition = {
  name: 'Номер заказа',
  kind: 'TEXT',
  contexts: [context],
  options: [],
  read_roles: ['project_admin', 'member', 'viewer'],
  write_roles: ['project_admin', 'member'],
}
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  async function add(overrides: Record<string, unknown> = {}, path = collection) {
    const r = await anna.send(path, post({ ...definition, ...overrides }))
    assert.equal(r.statusCode, 201, r.body)
    return r.json<FieldDefinition>()
  }
  async function create(custom_fields: Record<string, unknown> = {}) {
    const r = await anna.send(project + '/issues', post({ ...task, custom_fields }))
    assert.equal(r.statusCode, 201, r.body)
    return r.json<{ id: string; key: string; custom_fields: DisplayField[]; version: number }>()
  }
  return { ...f, anna, ivan, add, create }
}
const config = (operation = 'CREATE', issue?: string) =>
  project +
  '/configuration?type_id=' +
  task.type_id +
  '&operation=' +
  operation +
  (issue ? '&issue_id=' + issue : '')
test('B3-05 B3-06 W1-01: apply the most specific field context, reject equal intersections and report all required fields before allocation', async (t) => {
  const { anna, ivan, add, create } = await setup(t)
  const specific = { ...context, type_id: task.type_id, default_value: 'для ошибки' }
  const shared = { ...context, project_id: smokeProjects.north }
  const ambiguous = await anna.send('/fields', post({ ...definition, contexts: [specific, shared] }))
  assert.equal(ambiguous.statusCode, 422)
  assert.equal((await ivan.send(collection, post(definition))).statusCode, 403)
  assert.equal((await ivan.send('/fields')).statusCode, 403)
  const common = await add(
    { contexts: [context, specific, { ...shared, type_id: task.type_id, default_value: 'для SHOP' }] },
    '/fields',
  )
  const first = await add({
    name: 'Сумма',
    kind: 'NUMBER',
    contexts: [{ ...context, screens: [{ operation: 'CREATE', position: 7, required: true }, all[1]] }],
  })
  const second = await add({
    name: 'Подтверждено',
    kind: 'CHECKBOX',
    contexts: [{ ...context, screens: [{ operation: 'CREATE', position: 3, required: true }, all[1]] }],
  })
  const initial = await anna.send(config())
  assert.equal(initial.statusCode, 200, initial.body)
  assert.deepEqual(
    initial.json().fields.map((f: DisplayField) => f.id),
    [common.id, second.id, first.id],
  )
  assert.equal(initial.json().fields[0].value, 'для SHOP')
  const missing = await anna.send(project + '/issues', post(task))
  assert.equal(missing.statusCode, 422)
  assert.deepEqual(
    missing
      .json()
      .errors.map((e: { field: string }) => e.field)
      .sort(),
    [first.id, second.id].map((id) => 'custom_fields.' + id).sort(),
  )
  const issue = await create({ [first.id]: 0, [second.id]: false })
  assert.equal(issue.key, 'SHOP-42')
  assert.deepEqual(Object.fromEntries(issue.custom_fields.map((f) => [f.id, f.value])), {
    [common.id]: 'для SHOP',
    [first.id]: 0,
    [second.id]: false,
  })
  const path = '/issues/' + issue.id
  assert.equal((await anna.send(path, patch({ custom_fields: { [first.id]: 7 } }))).statusCode, 422)
  assert.equal((await anna.send(path, patch({ custom_fields: { [randomUUID()]: 'x' } }))).statusCode, 422)
  assert.equal((await anna.send(path)).json().version, 1)
  assert.equal((await anna.send(config('EDIT', randomUUID()))).statusCode, 404)
  assert.equal((await anna.send(config().replace(task.type_id, randomUUID()))).statusCode, 422)
  assert.equal((await anna.send('/fields?limit=1')).json().data[0].id, common.id)
  const page = (await anna.send(collection + '?limit=1')).json()
  assert.equal(page.has_more, true)
  assert.notEqual(
    (await anna.send(collection + '?limit=1&cursor=' + page.next_cursor)).json().data[0].id,
    page.data[0].id,
  )
})

test('B3-05 B1-03 W1-03 A3-03: enforce field roles independently from screens, history, direct writes and replay', async (t) => {
  const { anna, ivan, add, create } = await setup(t)
  const f = await add()
  const issue = await create({ [f.id]: 'сумма скрыта' })
  const path = '/issues/' + issue.id
  const command = { ...patch({ custom_fields: { [f.id]: 'не публиковать' } }), key: randomUUID() }
  const edited = await ivan.send(path, command)
  assert.equal(edited.statusCode, 200, edited.body)
  assert.equal(edited.json().version, 2)
  assert.ok((await ivan.send(path + '/history')).body.includes('не публиковать'))
  const url = collection + '/' + f.id
  assert.equal((await anna.send(url, patch({ write_roles: ['project_admin'] }))).statusCode, 200)
  assert.equal((await ivan.send(path, patch({ custom_fields: { [f.id]: null } }, 2))).statusCode, 403)
  assert.equal((await ivan.send(config('EDIT', issue.id))).json().fields[0].writable, false)
  assert.equal((await anna.send(url, patch({ read_roles: ['project_admin'] }, 2))).statusCode, 200)
  for (const res of [
    await ivan.send(path),
    await ivan.send(path + '/history'),
    await ivan.send(path, command),
    await ivan.send(config('EDIT', issue.id)),
  ]) {
    assert.doesNotMatch(res.body, /не публиковать|сумма скрыта|Номер заказа/)
  }
  assert.equal((await ivan.send(path, patch({ custom_fields: { [f.id]: 'x' } }, 2))).statusCode, 422)
  assert.ok((await anna.send(path + '/history')).body.includes('сумма скрыта'))
  assert.equal((await anna.send(url, patch({ active: false }, 1))).statusCode, 412)
  assert.equal((await anna.send(url, patch({ active: false }, 3))).statusCode, 200)
  assert.deepEqual((await anna.send(path)).json().custom_fields, [])
  assert.equal((await anna.send(url, patch({ active: true }, 4))).statusCode, 200)
  assert.equal((await anna.send(path)).json().custom_fields[0].value, 'не публиковать')
})

test('B3-05 B3-02: stable option ids, retired values, per-operation screens and transition rollback', async (t) => {
  const { anna, add, create } = await setup(t)
  const options = ['Низкий', 'Высокий'].map((name) => ({ name, active: true }))
  const f = await add({ kind: 'SINGLE_SELECT', options })
  const [a, b] = f.options
  const other = await add({
    name: 'Итог',
    kind: 'MULTI_SELECT',
    options,
    contexts: [{ ...context, screens: [all[1], { operation: 'TRANSITION', position: 0, required: true }] }],
  })
  const issue = await create({ [f.id]: a!.id })
  const path = '/issues/' + issue.id
  const updated = await anna.send(collection + '/' + f.id, patch({ options: [b, { ...a, active: false }] }))
  assert.equal(updated.statusCode, 200, updated.body)
  assert.deepEqual(
    updated.json().options.map((o: { id: string }) => o.id),
    [b!.id, a!.id],
  )
  assert.equal((await anna.send(config())).json().fields[0].options.length, 1)
  const display = (await anna.send(path)).json().custom_fields.find((o: DisplayField) => o.id === f.id)
  assert.equal(display.value, a!.id)
  assert.equal(display.options.find((o: { id: string }) => o.id === a!.id).active, false)
  assert.equal(
    (await anna.send(project + '/issues', post({ ...task, custom_fields: { [f.id]: a!.id } }))).statusCode,
    422,
  )
  assert.equal(
    (await anna.send(path, patch({ custom_fields: { [f.id]: other.options[0]!.id } }))).statusCode,
    422,
  )
  const move = path + '/transitions'
  const start = (await anna.send(move))
    .json()
    .data.find((v: { to_status: { category: string } }) => v.to_status.category === 'IN_PROGRESS')
  assert.ok(start.fields.custom_fields.some((v: DisplayField) => v.id === other.id && v.required))
  for (const value of [null, [], [a!.id], [other.options[0]!.id, other.options[0]!.id]]) {
    assert.equal(
      (
        await anna.send(
          move,
          post({ transition_id: start.id, fields: { custom_fields: { [other.id]: value } } }, 1),
        )
      ).statusCode,
      422,
    )
  }
  assert.equal((await anna.send(path)).json().version, 1)
  const moved = await anna.send(
    move,
    post({ transition_id: start.id, fields: { custom_fields: { [other.id]: [other.options[1]!.id] } } }, 1),
  )
  assert.equal(moved.statusCode, 200, moved.body)
  assert.equal(moved.json().version, 2)
  assert.deepEqual(moved.json().custom_fields.find((v: DisplayField) => v.id === other.id).value, [
    other.options[1]!.id,
  ])
  assert.equal((await anna.send(path, patch({ custom_fields: { [f.id]: b!.id } }, 2))).statusCode, 200)
  assert.equal((await anna.send(path, patch({ custom_fields: { [f.id]: a!.id } }, 3))).statusCode, 422)
  assert.ok((await anna.send(path + '/history')).body.includes(a!.id))
})

test('B3-05: validate and persist date, instant, user, URL and long text without coercion', async (t) => {
  const { anna, add, create } = await setup(t)
  const data: [string, unknown, unknown][] = [
    ['DATE', '2028-02-29', '2027-02-29'],
    ['DATETIME', '2028-02-01T12:00:00+03:00', '2028-02-01T12:00:00'],
    ['USER', smoke.ivan, smoke.owner],
    ['URL', 'https://example.org/контакт', 'javascript:alert(1)'],
    ['LONG_TEXT', 'строка\n'.repeat(150), false],
  ]
  const good: Record<string, unknown> = {},
    bad: Record<string, unknown> = {}
  for (const [kind, v, b] of data) {
    const { id } = await add({ name: kind, kind })
    good[id] = v
    bad[id] = b
  }
  const rejected = await anna.send(project + '/issues', post({ ...task, custom_fields: bad }))
  assert.equal(rejected.statusCode, 422)
  assert.equal(rejected.json().errors.length, data.length)
  const issue = await create(good)
  for (const field of issue.custom_fields)
    assert.equal(field.value, field.kind === 'DATETIME' ? '2028-02-01T09:00:00.000Z' : good[field.id])
  const unchanged = await anna.send('/issues/' + issue.id, patch({ custom_fields: good }))
  assert.equal(unchanged.json().version, 1)
  const cleared = await anna.send(
    '/issues/' + issue.id,
    patch({ custom_fields: Object.fromEntries(Object.keys(good).map((id) => [id, null])) }),
  )
  assert.equal(cleared.json().version, 2)
  assert.ok(cleared.json().custom_fields.every((v: DisplayField) => v.value === null))
})

test('B3-05 A3-03: field conversion is scoped, versioned and atomic including every issue and history entry', async (t) => {
  const { anna, ivan, add, create, adminUrl } = await setup(t)
  const f = await add({ contexts: [{ ...context, default_value: '5' }] })
  const field = collection + '/' + f.id
  const a = await create({ [f.id]: '15.75' }),
    b = await create({ [f.id]: 'invalid' })
  const target = { kind: 'NUMBER' }
  const preview = () => anna.send(field + '/preview', { ...post(target), noKey: true })
  const migrate = (token: string, version = 1) =>
    anna.send(field + '/migrate', post({ ...target, preview: token }, version))
  const change = (value: string, version: number) =>
    anna.send('/issues/' + b.id, patch({ custom_fields: { [f.id]: value } }, version))
  assert.equal((await anna.send(field, patch(target))).statusCode, 422)
  assert.equal((await ivan.send(field + '/preview', post(target))).statusCode, 403)
  assert.deepEqual((await preview()).json(), { count: 2, invalid: 1, preview: null })
  assert.equal((await change('12', 1)).statusCode, 200)
  const stale = (await preview()).json().preview
  assert.ok(stale)
  assert.equal((await change('14', 2)).statusCode, 200)
  assert.equal((await migrate(stale)).statusCode, 409)
  const token = (await preview()).json().preview
  assert.equal((await migrate(token, 2)).statusCode, 412)
  assert.equal(
    (await anna.send(field + '/migrate', post({ kind: 'LONG_TEXT', preview: token }, 1))).statusCode,
    409,
  )
  const admin = new pg.Client({ connectionString: adminUrl })
  await admin.connect()
  try {
    await admin.query(`create function fail_conversion() returns trigger language plpgsql as $$
      begin if new.kind='NUMBER' and (select count(*) from public.issue_field_values where kind='NUMBER')=2 then
      raise exception 'test interrupted conversion'; end if; return new;end $$;
      create trigger fail_conversion after update on public.issue_field_values for each row execute function fail_conversion()`)
    assert.equal((await migrate(token)).statusCode, 500)
    assert.equal((await anna.send(collection)).json().data[0].kind, 'TEXT')
    for (const original of [a, b]) {
      const saved = (await anna.send('/issues/' + original.id)).json()
      assert.equal(saved.version, original === a ? 1 : 3)
      assert.equal(saved.custom_fields[0].kind, 'TEXT')
      assert.equal((await anna.send('/issues/' + original.id + '/history')).json().data.length, saved.version)
    }
    await admin.query('drop trigger fail_conversion on public.issue_field_values')
  } finally {
    await admin.end()
  }
  const result = await migrate(token)
  assert.equal(result.statusCode, 200, result.body)
  assert.equal(result.json().contexts[0].default_value, 5)
  assert.equal((await create()).custom_fields[0]!.value, 5)
  const saved = (await anna.send('/issues/' + a.id)).json()
  assert.equal(saved.version, 2)
  assert.equal(saved.custom_fields[0].value, 15.75)
  const history = (await anna.send('/issues/' + a.id + '/history')).json()
  assert.deepEqual(history.data[0].changes['cf[' + f.id + ']'], { from: '15.75', to: 15.75 })
  assert.equal((await migrate(token)).statusCode, 412)
})

test('B3-05: switching between text, selects and users requires an explicit lossless mapping and project access', async (t) => {
  const { anna, add, create } = await setup(t)
  const f = await add()
  const issue = await create({ [f.id]: 'Оплачено' })
  const url = collection + '/' + f.id
  const convert = async (kind: string, version: number, labels?: string[]) => {
    const check = await anna.send(url + '/preview', post({ kind, labels }))
    assert.equal(check.statusCode, 200, check.body)
    const { preview } = check.json()
    assert.ok(preview)
    const applied = await anna.send(url + '/migrate', post({ kind, labels, preview }, version))
    assert.equal(applied.statusCode, 200, applied.body)
    return applied.json<FieldDefinition>()
  }
  assert.equal((await anna.send(url + '/preview', post({ kind: 'TEXT' }))).statusCode, 422)
  assert.equal((await anna.send(url + '/preview', post({ kind: 'SINGLE_SELECT' }))).statusCode, 422)
  assert.equal(
    (await anna.send(url + '/preview', post({ kind: 'SINGLE_SELECT', labels: ['Срок'] }))).json().invalid,
    1,
  )
  const single = await convert('SINGLE_SELECT', 1, ['Оплачено', 'Ожидание'])
  const option = single.options[0]!.id
  const multi = await convert('MULTI_SELECT', 2)
  assert.equal(multi.options[0]!.id, option)
  const path = '/issues/' + issue.id
  assert.deepEqual((await anna.send(path)).json().custom_fields[0].value, [option])
  await convert('SINGLE_SELECT', 3)
  const text = await convert('TEXT', 4)
  assert.deepEqual(text.options, [])
  assert.equal((await anna.send(path)).json().custom_fields[0].value, 'Оплачено')
  assert.equal((await anna.send(path, patch({ custom_fields: { [f.id]: smoke.owner } }, 5))).statusCode, 200)
  assert.equal((await anna.send(url + '/preview', post({ kind: 'USER' }))).json().invalid, 1)
  assert.equal((await anna.send(path, patch({ custom_fields: { [f.id]: smoke.ivan } }, 6))).statusCode, 200)
  await convert('USER', 5)
  assert.equal((await anna.send(path)).json().custom_fields[0].value, smoke.ivan)
  assert.equal((await anna.send(url, patch({ write_roles: ['member'] }, 6))).statusCode, 200)
  assert.equal((await anna.send(url + '/preview', post({ kind: 'LONG_TEXT' }))).statusCode, 403)
})

test('B3-05: reject ambiguous, incomplete or out-of-scope definitions without orphaning active values', async (t) => {
  const { anna, add, create } = await setup(t)
  const bad = [
    { write_roles: ['guest'] },
    { read_roles: ['member', 'member'] },
    { kind: 'SINGLE_SELECT' },
    { options: [{ id: randomUUID(), name: 'Пункт', active: true }] },
    { kind: 'NUMBER', contexts: [{ ...context, default_value: '1' }] },
    { contexts: [{ ...context, screens: [all[0], all[0]] }] },
    { contexts: [{ ...context, project_id: smokeProjects.south }] },
    { contexts: [{ ...context, type_id: randomUUID() }] },
    { write_roles: [], contexts: [{ ...context, screens: [{ ...all[0], required: true }] }] },
    { kind: 'USER', contexts: [{ ...context, default_value: smoke.owner }] },
  ]
  for (const part of bad)
    assert.equal(
      (await anna.send(collection, post({ ...definition, ...part }))).statusCode,
      422,
      JSON.stringify(part),
    )
  const f = await add({ kind: 'SINGLE_SELECT', options: [{ name: 'Первый', active: true }] })
  const id = f.options[0]!.id
  const url = collection + '/' + f.id
  assert.equal((await anna.send(url, patch({ options: [] }))).statusCode, 422)
  assert.equal(
    (await anna.send(url, patch({ options: [{ id: randomUUID(), name: 'Подмена', active: true }] })))
      .statusCode,
    422,
  )
  assert.equal((await anna.send(collection + '/' + randomUUID(), patch({ active: false }))).statusCode, 404)
  const d = await anna.send(url, patch({ contexts: [{ ...context, default_value: id }] }))
  assert.equal(d.statusCode, 200, d.body)
  const i = await create()
  assert.equal(i.custom_fields[0]!.value, id)
  const other = (await anna.send(project)).json().types.find((v: { id: string }) => v.id !== task.type_id)
  const lost = await anna.send(url, patch({ contexts: [{ ...context, type_id: other.id }] }, 2))
  assert.equal(lost.statusCode, 422)
  assert.equal(lost.json().errors[0].code, 'IN_USE')
  const mismatched = config('EDIT', i.id).replace(task.type_id, other.id)
  assert.equal((await anna.send(mismatched)).statusCode, 404)
  const inactive = await anna.send(url, patch({ options: [{ ...f.options[0], active: false }] }, 2))
  assert.equal(inactive.statusCode, 422)
  assert.equal((await anna.send(url + '/preview', post({ kind: 'NUMBER' }))).statusCode, 422)
})

test('W4-03 W4-04 B3-05: custom search predicates require the typed value, visible context and read role', async (t) => {
  const { anna, ivan, add, create } = await setup(t)
  const options = ['Alpha', 'Beta', 'Gamma'].map((name) => ({ name, active: true }))
  const amount = await add({ name: 'Сумма', kind: 'NUMBER' })
  const text = await add({ name: 'Основание', kind: 'LONG_TEXT' })
  const flags = await add({ name: 'Модули', kind: 'MULTI_SELECT', options })
  const flag = await add({ name: 'Канал', kind: 'SINGLE_SELECT', options })
  const owner = await add({ name: 'Заказчик', kind: 'USER' })
  const checked = await add({ name: 'Включить', kind: 'CHECKBOX' })
  const date = await add({ name: 'Срок оплаты', kind: 'DATE' })
  const stamp = await add({ name: 'Старт', kind: 'DATETIME' })
  const privateField = await add({
    name: 'Служебное',
    read_roles: ['project_admin'],
    write_roles: ['project_admin'],
  })
  const internal = await add({ name: 'Без просмотра', contexts: [{ ...context, screens: [all[0]] }] })
  const a = await create({
    [amount.id]: -1.5,
    [text.id]: 'Заказ 50%_!',
    [owner.id]: smoke.anna,
    [flags.id]: [flags.options[0]!.id, flags.options[1]!.id],
    [flag.id]: flag.options[2]!.id,
    [checked.id]: false,
    [date.id]: '1997-08-03',
    [stamp.id]: '1997-08-04T03:00:00+03:00',
    [privateField.id]: 'Не видно',
    [internal.id]: 'Скрыто',
  })
  const b = await create({ [amount.id]: 5, [flags.id]: [flags.options[2]!.id], [checked.id]: true })
  const c = await create()
  const cf = (r: FieldDefinition) => 'cf[' + r.id + ']'
  const find = async (jql: string, actor = anna) => actor.send('/search', post({ jql, fields: ['key'] }))
  const keys = async (jql: string) => {
    const r = await find(jql)
    assert.equal(r.statusCode, 200, jql + ' · ' + r.body)
    return r.json().data.map((i: { id: string }) => i.id)
  }
  const matching = [
    cf(amount) + ' <= -1.5',
    cf(text) + ' ~ "зАКАЗ 50%_!"',
    cf(owner) + ' = currentUser()',
    cf(owner) + ' = "' + smoke.anna + '"',
    cf(flags) + ' in (Beta,Alpha)',
    cf(flags) + ' != Gamma',
    cf(flag) + ' = "' + flag.options[2]!.id + '"',
    cf(checked) + ' = false',
    cf(date) + ' = "1997-08-03"',
    cf(date) + ' < startOfDay()',
    cf(stamp) + ' < startOfDay()',
    cf(stamp) + ' = "1997-08-04T00:00:00Z"',
    cf(privateField) + ' IS NOT EMPTY',
  ]
  assert.deepEqual(await keys(matching.join(' AND ')), [a.id])
  assert.deepEqual(await keys(cf(flags) + ' not in (Beta)'), [b.id])
  assert.deepEqual(await keys(cf(flags) + ' is empty'), [c.id])
  assert.deepEqual(await keys(cf(amount) + ' IN (-1.5,5) ORDER BY ' + cf(amount) + ' DESC'), [b.id, a.id])
  assert.deepEqual(await keys(cf(amount) + ' NOT IN (5)'), [a.id])
  for (const q of [
    cf(internal) + ' IS EMPTY',
    cf(amount) + ' ~ 2',
    cf(amount) + ' = "2"',
    cf(checked) + ' = other',
    cf(flag) + ' = unknown',
    cf(owner) + ' = Anna',
    cf(text) + ' > val',
    cf(stamp) + ' = "yesterday"',
    cf(date) + ' = "2027-02-29"',
    cf(checked) + ' = currentUser()',
    cf(text) + ' = startOfDay()',
    'project = SHOP ORDER BY cf[' + randomUUID() + ']',
  ]) {
    assert.equal((await find(q)).statusCode, 422, q)
  }
  for (const q of [
    cf(privateField) + ' IS EMPTY',
    cf(privateField) + ' ~ "видно"',
    'project = SHOP ORDER BY ' + cf(privateField),
  ])
    assert.equal((await find(q, ivan)).statusCode, 422)
})

test('W1-07 B3-05 B1-05: only visible and writable creation fields transfer to a clone, including false and zero', async (t) => {
  const { anna, ivan, add, create } = await setup(t)
  const secret = await add({
    name: 'Закрытая ставка',
    read_roles: ['project_admin'],
    write_roles: ['project_admin'],
  })
  const displayOnly = await add({ name: 'Примечания', write_roles: ['project_admin'] })
  const amount = await add({ kind: 'NUMBER', name: 'Расходы' })
  const flag = await add({ kind: 'CHECKBOX', name: 'Нужна доставка' })
  const initial = await create({
    [secret.id]: 'приватно',
    [displayOnly.id]: 'данные',
    [amount.id]: 0,
    [flag.id]: false,
  })
  const path = '/issues/' + initial.id + '/clone'
  const simple = await ivan.send(path, post({ summary: 'Копия участника' }, 1))
  assert.equal(simple.statusCode, 201, simple.body)
  assert.doesNotMatch(simple.body, /приватно|данные/)
  const fields = (await anna.send('/issues/' + simple.json().issue.id)).json().custom_fields as DisplayField[]
  const value = (id: string) => fields.find((f) => f.id === id)!.value
  assert.equal(value(secret.id), null)
  assert.equal(value(displayOnly.id), null)
  assert.equal(value(amount.id), 0)
  assert.equal(value(flag.id), false)
  const privileged = await anna.send(path, post({ summary: 'Копия администратора' }, 1))
  assert.equal(privileged.statusCode, 201, privileged.body)
  assert.match(privileged.body, /приватно/)
})
