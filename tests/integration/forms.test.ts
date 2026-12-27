import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { sql } from 'kysely'
import { FormAccess } from '../../packages/domain/src/form-access.js'
import { apiFixture, smoke, type Browser } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
const project_id = smokeProjects.north,
  type_id = smokeProjects.bug
const subject = { key: 'subject', target: 'summary', label: 'Тема', required: true }
const details = {
  key: 'details',
  target: 'description',
  label: 'Подробности',
  required: true,
  when: { key: 'subject', equals: 'Ошибка' },
}
const draft = {
  title: 'Вопрос к команде',
  project_id,
  type_id,
  mode: 'PUBLIC',
  questions: [subject, details],
}
const path = (id: string) => '/forms/' + id
const post = (body: unknown, version?: number) => ({
  method: 'POST' as const,
  body,
  key: randomUUID(),
  version,
})
const policy = '/settings/public-forms'
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test'),
    elena = await f.login('elena@north.test')
  const allow = async (enabled = true, version = 1) => {
    const result = await anna.send(policy, { method: 'PATCH', body: { enabled }, version })
    assert.equal(result.statusCode, 200, result.body)
    return result.json()
  }
  const create = async (mode = 'PUBLIC', questions: unknown[] = draft.questions) => {
    const input = post({ ...draft, mode, questions })
    const result = await anna.send('/forms', input)
    assert.equal(result.statusCode, 201, result.body)
    const form = result.json()
    assert.deepEqual((await anna.send('/forms', input)).json(), form)
    assert.ok(result.headers.location?.endsWith(path(form.id)))
    return path(form.id)
  }
  const publish = async (url: string, version = 1) => {
    const command = post({}, version)
    const result = await anna.send(url + '/publish', command)
    assert.equal(result.statusCode, 200, result.body)
    assert.deepEqual((await anna.send(url + '/publish', command)).json(), result.json())
    const { current_revision_id: revision_id } = result.json()
    assert.ok(revision_id)
    return revision_id as string
  }
  const open = async (url: string, user: Browser = f.browser()) => {
    const result = await anna.send(url + '/link')
    assert.equal(result.statusCode, 200, result.body)
    const token = result.json().token
    const auth = { 'x-form-token': token }
    const schema = await user.send(url, { headers: auth })
    assert.equal(schema.statusCode, 200, schema.body)
    const cookie = String(schema.headers['set-cookie'] ?? '').split(';')[0]!
    if (!user.cookie) {
      assert.match(cookie, /^kontur_form=/)
      user.cookie = cookie
    }
    return { user, token, auth, schema: schema.json() }
  }
  return { ...f, anna, ivan, elena, create, publish, allow, open }
}
const submit = (
  revision_id: string,
  headers: Record<string, string> = {},
  answers: unknown = { subject: 'Заявка' },
) => ({ ...post({ revision_id, answers }), headers })

test('AC-W3-03 A2-04 A3-03: public capabilities return only a receipt, one issue per anonymous session and key, and no issue access', async (t) => {
  const { allow, create, publish, open, anna, elena, db, logs } = await setup(t)
  await allow()
  const url = await create()
  const revision = await publish(url)
  const { user, token, auth, schema } = await open(url)
  assert.deepEqual(Object.keys(schema).sort(), ['questions', 'revision_id', 'title'])
  assert.ok(!JSON.stringify(schema).includes(project_id))
  assert.equal(schema.questions[0].target, undefined)
  assert.equal((await elena.send(url + '/link')).statusCode, 403)
  await assert.rejects(FormAccess.open(db, smoke.north, url.split('/').at(-1)!, token, randomUUID()), {
    code: 'NOT_FOUND',
  })
  const cmd = submit(revision, auth)
  const requests = await Promise.all([
    user.send(url + '/submissions', cmd),
    user.send(url + '/submissions', cmd),
  ])
  for (const r of requests) assert.equal(r.statusCode, 200, r.body)
  const receipt = requests[0]!.json()
  assert.deepEqual(Object.keys(receipt), ['receipt'])
  assert.deepEqual(requests[1]!.json(), receipt)
  assert.equal(
    (
      await user.send(url + '/submissions', {
        ...submit(revision, auth, { subject: 'Другая' }),
        key: cmd.key,
      })
    ).json().code,
    'KEY_REUSED',
  )
  const other = await open(url)
  const second = (await other.user.send(url + '/submissions', cmd)).json()
  assert.ok(second.receipt)
  assert.notEqual(second.receipt, receipt.receipt)
  const rows = await withTenant(db, smoke.north, async (tx) => {
    const { rows } = await sql<{
      key: string
      id: string
      state: string
      submitter_id: string | null
      summary: string
    }>`select i.key,i.id,i.summary,u.state,s.submitter_id from public.form_submissions s join public.issues i on i.id=s.issue_id join public.users u on u.id=i.creator_id`.execute(
      tx,
    )
    const records = await tx.selectFrom('idempotency_records').selectAll().execute()
    assert.ok(!JSON.stringify(records).includes(token))
    return rows
  })
  assert.equal(rows.length, 2)
  assert.ok(rows.every((r) => r.state === 'DISABLED' && r.submitter_id === null && r.summary === 'Заявка'))
  assert.equal((await anna.send('/issues/' + rows[0]!.id)).statusCode, 200)
  assert.ok([401, 404].includes((await user.send('/issues/' + rows[0]!.id, { headers: auth })).statusCode))
  assert.ok(
    [401, 404].includes((await user.send('/issues/by-key/' + rows[0]!.key, { headers: auth })).statusCode),
  )
  assert.ok(!logs.join('\n').includes(token))
})

test('W3-03 A2-04: invalid, wrong-tenant and revoked tokens cannot read, validate or replay even with cookies', async (t) => {
  const { allow, create, publish, open, anna, ivan, browser } = await setup(t)
  const url = await create()
  assert.equal((await anna.send(url + '/publish', post({}, 1))).statusCode, 403)
  assert.equal((await ivan.send('/forms', post(draft))).statusCode, 403)
  assert.equal(
    (await ivan.send(policy, { method: 'PATCH', body: { enabled: true }, version: 1 })).statusCode,
    403,
  )
  assert.deepEqual((await anna.send(policy)).json(), { enabled: false, version: 1 })
  await allow()
  const revision = await publish(url)
  const { user, auth } = await open(url)
  const cmd = submit(revision, auth)
  for (const headers of [{}, { 'x-form-token': 'invalid' }]) {
    assert.equal((await user.send(url, { headers })).statusCode, 404)
    assert.equal(
      (
        await user.send(url + '/submissions', {
          method: 'POST',
          noKey: true,
          headers,
          body: { invalid: true },
        })
      ).statusCode,
      404,
    )
  }
  assert.equal(
    (
      await anna.send(url + '/submissions', {
        method: 'POST',
        noKey: true,
        headers: { 'x-csrf-token': undefined },
        body: { bad: true },
      })
    ).statusCode,
    404,
  )
  const wrong = browser()
  wrong.tenant = randomUUID()
  assert.equal((await wrong.send(url, { headers: auth })).statusCode, 404)
  assert.equal((await wrong.send(url + '/submissions', cmd)).statusCode, 404)
  assert.equal((await user.send(url + '/submissions', { ...cmd, noKey: true })).statusCode, 428)
  assert.equal((await browser().send(url + '/submissions', cmd)).statusCode, 428)
  assert.equal((await user.send(url + '/submissions', cmd)).statusCode, 200)
  assert.equal((await anna.send(url + '/revoke', post({}, 1))).statusCode, 412)
  assert.equal((await anna.send(url + '/revoke', post({}, 2))).statusCode, 200)
  assert.equal((await user.send(url, { headers: auth })).statusCode, 404)
  assert.equal((await user.send(url + '/submissions', cmd)).statusCode, 404)
  await publish(url, 3)
  const again = await open(url)
  assert.notEqual(again.token, auth['x-form-token'])
  assert.equal((await user.send(url, { headers: auth })).statusCode, 404)
  await allow(false, 2)
  assert.equal((await again.user.send(url, { headers: again.auth })).statusCode, 404)
  await allow(true, 3)
  assert.equal((await again.user.send(url, { headers: again.auth })).statusCode, 404)
})

test('W3-03: creator and member modes, submitted identities, immutable revisions and stale submissions', async (t) => {
  const { create, publish, anna, elena, ivan, browser, db } = await setup(t)
  const url = await create('CREATORS')
  const revision = await publish(url)
  assert.equal((await browser().send(url)).statusCode, 404)
  assert.equal((await elena.send(url)).statusCode, 404)
  assert.equal((await ivan.send(url)).statusCode, 200)
  assert.equal((await ivan.send(url + '/submissions', submit(revision))).statusCode, 200)
  const edit = { type_id, questions: draft.questions }
  const changed = await anna.send(url, {
    method: 'PATCH',
    body: { ...edit, mode: 'MEMBERS', title: 'Новая форма' },
    version: 2,
  })
  assert.equal(changed.statusCode, 200, changed.body)
  assert.equal((await ivan.send(url)).json().title, draft.title)
  const next = await publish(url, 3)
  assert.notEqual(next, revision)
  assert.equal((await elena.send(url)).json().title, 'Новая форма')
  assert.equal((await elena.send(url + '/submissions', submit(revision))).statusCode, 409)
  assert.equal((await elena.send(url + '/submissions', submit(next))).statusCode, 200)
  await withTenant(db, smoke.north, async (tx) => {
    const { rows } = await sql<{
      creator_id: string
      submitter_id: string
    }>`select i.creator_id,s.submitter_id from public.form_submissions s join public.issues i on i.id=s.issue_id order by s.created_at`.execute(
      tx,
    )
    assert.equal(rows[0]!.creator_id, smoke.ivan)
    assert.equal(rows[1]!.submitter_id, smoke.elena)
    assert.notEqual(rows[1]!.creator_id, smoke.elena)
  })
})

test('W3-03 Q1-02: no arbitrary assignments, hidden answers or quota bypass by rotating cookies', async (t) => {
  const { allow, create, publish, open, anna } = await setup(t)
  await allow()
  const missing = await create('PUBLIC', [])
  assert.equal((await anna.send(missing + '/publish', post({}, 1))).statusCode, 422)
  const url = await create()
  const revision = await publish(url)
  const { user, auth } = await open(url)
  for (const answers of [
    {},
    { subject: 'Ошибка' },
    { subject: 'Иное', details: 'Скрыто' },
    { subject: 'Иное', assignee_id: smoke.ivan },
    { subject: 12 },
  ]) {
    const result = await user.send(url + '/submissions', submit(revision, auth, answers))
    assert.equal(result.statusCode, 422, result.body)
  }
  const valid = submit(revision, auth, { subject: 'Ошибка', details: 'При открытии' })
  for (let i = 0; i < 5; i++) assert.equal((await user.send(url + '/submissions', valid)).statusCode, 200)
  const fresh = await open(url)
  const throttled = await fresh.user.send(url + '/submissions', valid)
  assert.equal(throttled.statusCode, 429, throttled.body)
  assert.ok(Number(throttled.headers['retry-after']) > 0)
  assert.equal((await fresh.user.send(url + '/submissions', { ...valid, ip: '192.0.2.1' })).statusCode, 200)
})

test('W3-03 B3-05 A2-04: publish only total mappings, reject forward conditions and keep private questions out of the public schema', async (t) => {
  const { anna, ivan, allow, create, publish, open, db } = await setup(t)
  await allow()
  const collection = '/projects/' + project_id + '/fields'
  const add = async (kind: string, required: boolean, roles = ['project_admin', 'member']) => {
    const r = await anna.send(
      collection,
      post({
        name: 'Сведения ' + kind,
        kind,
        read_roles: roles,
        write_roles: roles,
        options:
          kind === 'SINGLE_SELECT'
            ? [
                { name: 'Запрос', active: true },
                { name: 'Сбой', active: true },
              ]
            : [],
        contexts: [
          {
            project_id: null,
            type_id,
            default_value: null,
            screens: [
              { operation: 'CREATE', position: 1, required },
              { operation: 'VIEW', position: 1, required: false },
            ],
          },
        ],
      }),
    )
    assert.equal(r.statusCode, 201, r.body)
    return r.json()
  }
  const category = await add('SINGLE_SELECT', true)
  const secret = await add('NUMBER', false, ['project_admin'])
  const contact = await add('USER', false)
  const choice = { key: 'kind', label: 'Причина', required: true, target: category.id }
  const option = category.options[0].id
  const more = { ...details, when: { key: 'kind', equals: option } }
  const url = await create('PUBLIC', [subject])
  const save = async (questions: unknown[], version: number) => {
    const result = await anna.send(url, {
      method: 'PATCH',
      version,
      body: { title: draft.title, mode: 'PUBLIC', type_id, questions },
    })
    assert.equal(result.statusCode, 200, result.body)
  }
  const bad = async (version: number, code: string) => {
    const r = await anna.send(url + '/publish', post({}, version))
    assert.equal(r.statusCode, 422, r.body)
    assert.equal(r.json().errors[0].code, code)
  }
  await bad(1, 'REQUIRED_SOURCE')
  await save([subject, { ...choice, required: false }], 1)
  await bad(2, 'REQUIRED_SOURCE')
  await save([subject, more, choice], 2)
  await bad(3, 'INVALID_CONDITION')
  await save([subject, choice, { ...choice, key: 'second' }], 3)
  await bad(4, 'DUPLICATE')
  await save([subject, choice, { ...details, target: secret.id }], 4)
  await bad(5, 'UNAVAILABLE')
  await save([subject, choice, { ...details, target: contact.id }], 5)
  await bad(6, 'UNAVAILABLE')
  await save([subject, choice, more], 6)
  const revision = await publish(url, 7)
  const { user, auth, schema } = await open(url)
  assert.ok(!JSON.stringify(schema).includes(category.id))
  assert.ok(!JSON.stringify(schema).includes(secret.id))
  assert.deepEqual(
    schema.questions[1].options.map((o: { name: string }) => o.name),
    ['Запрос', 'Сбой'],
  )
  const answers = { subject: 'Нужно помочь', kind: option }
  const send = (values: unknown) => user.send(url + '/submissions', submit(revision, auth, values))
  assert.equal((await send(answers)).statusCode, 422)
  assert.equal((await send({ ...answers, kind: randomUUID() })).statusCode, 422)
  const response = await send({ ...answers, details: 'Нужна настройка' })
  assert.equal(response.statusCode, 200, response.body)
  const issue = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('form_submissions').select('issue_id').executeTakeFirstOrThrow(),
  )
  const stored = (await anna.send('/issues/' + issue.issue_id)).json()
  assert.equal(stored.description, 'Нужна настройка')
  assert.equal(stored.custom_fields.find((r: { id: string }) => r.id === category.id).value, option)
  const retire = await anna.send(collection + '/' + category.id, {
    method: 'PATCH',
    version: 1,
    body: { options: [{ ...category.options[0], active: false }, category.options[1]] },
  })
  assert.equal(retire.statusCode, 200, retire.body)
  assert.equal((await send({ ...answers, details: 'Нужна настройка' })).statusCode, 409)
  assert.equal((await user.send(url, { headers: auth })).statusCode, 409)
  assert.equal((await ivan.send('/projects/' + project_id + '/forms')).statusCode, 403)
})

test('W3-03 Q1-02: private bindings, signed cookies, project pagination, configurable per-address quota and independent forms', async (t) => {
  const { anna, ivan, allow, create, publish, open, db, browser, server, config } = await setup(t)
  const list = '/projects/' + project_id + '/forms'
  await allow()
  const url = await create(),
    other = await create()
  const revision = await publish(url),
    next = await publish(other)
  assert.deepEqual((await anna.send(list + '?limit=1')).json().data.length, 1)
  const page = (await anna.send(list + '?limit=1')).json()
  assert.equal(page.has_more, true)
  const last = (await anna.send(list + '?limit=1&cursor=' + encodeURIComponent(page.next_cursor))).json()
  assert.equal(last.has_more, false)
  assert.notEqual(page.data[0].id, last.data[0].id)
  assert.equal(page.data[0].has_changes, false)
  const { user, token, auth } = await open(url)
  const second = await open(other)
  assert.equal((await browser().send(other, { headers: auth })).statusCode, 404)
  assert.equal((await user.send(other + '/submissions', submit(next, second.auth))).statusCode, 428)
  const corrupt = await server.inject({
    url: '/api/v1/tenants/' + smoke.north + url + '/submissions',
    method: 'POST',
    headers: { origin: config.WEB_ORIGIN, 'x-form-token': 'bad', 'content-type': 'application/json' },
    payload: '{bad json',
  })
  assert.equal(corrupt.statusCode, 404)
  const max = await anna.send('/limits', { method: 'PATCH', version: 1, body: { public_form: 2 } })
  assert.equal(max.statusCode, 200, max.body)
  const cmd = submit(revision, auth)
  const result = await Promise.all(Array.from({ length: 4 }, () => user.send(url + '/submissions', cmd)))
  assert.deepEqual(result.map((r) => r.statusCode).sort(), [200, 200, 429, 429])
  const otherResult = await second.user.send(other + '/submissions', {
    ...submit(next, second.auth),
    key: cmd.key,
    ip: '192.0.2.12',
  })
  assert.equal(otherResult.statusCode, 200)
  assert.notEqual(otherResult.json().receipt, result.find((r) => r.statusCode === 200)?.json().receipt)
  const signed = await ivan.send(url + '/submissions', { ...cmd, ip: '192.0.2.10' })
  assert.equal(signed.statusCode, 200)
  const listMembers = (await anna.send('/members')).json()
  assert.ok(!JSON.stringify(listMembers).includes('forms.invalid'))
  const routes = await db.selectFrom('form_routes').selectAll().execute()
  assert.deepEqual(routes, [])
  await withTenant(db, smoke.north, async (tx) => {
    const rows = await tx.selectFrom('form_routes').selectAll().execute()
    assert.equal(rows.length, 2)
    assert.ok(!JSON.stringify(rows).includes(token))
    assert.ok(
      !JSON.stringify(await tx.selectFrom('form_windows').selectAll().execute()).includes('192.0.2.12'),
    )
    const submitter = await tx
      .selectFrom('form_submissions as s')
      .innerJoin('issues as i', 'i.id', 's.issue_id')
      .select(['i.creator_id', 's.submitter_id'])
      .where('s.receipt', '=', signed.json().receipt)
      .executeTakeFirstOrThrow()
    assert.deepEqual(submitter, { creator_id: smoke.ivan, submitter_id: smoke.ivan })
  })
  await assert.rejects(
    withTenant(db, smoke.north, (tx) => sql`update public.form_revisions set schema='{}'`.execute(tx)),
    { code: '42501' },
  )
})
