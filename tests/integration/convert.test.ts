import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { apiFixture, smoke } from '../fixtures/api.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
const project = '/projects/' + smokeProjects.north
const post = (body: unknown, version?: number) => ({
  method: 'POST' as const,
  key: randomUUID(),
  body,
  version,
})
const path = (id: string) => '/issues/' + id
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test'),
    elena = await f.login('elena@north.test')
  const settings = (await anna.send(project)).json<ProjectDetail>()
  const type = (code: string) => settings.types.find((x) => x.code === code)!.id
  const sub = settings.types.find((x) => x.level === -1)!.id
  const create = async (extra = {}) => {
    const response = await anna.send(
      project + '/issues',
      post({ summary: 'Принять отчёт', description: 'Содержимое', type_id: smokeProjects.bug, ...extra }),
    )
    assert.equal(response.statusCode, 201, response.body)
    return response.json<IssueDetail>()
  }
  const preview = async (id: string, body: unknown) => {
    const res = await anna.send(path(id) + '/convert/preview', { ...post(body), noKey: true })
    assert.equal(res.statusCode, 200, res.body)
    return res.json()
  }
  return { ...f, anna, ivan, elena, create, type, sub, preview, settings }
}

test('W1-05 W1-04 AC-W1-04 B1-05: demote with explicit access confirmation, promote with the inherited audience, preserve all references', async (t) => {
  const { anna, ivan, elena, create, sub, type, preview, db } = await setup(t)
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Отчётность', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const parent = await create({ security_level_id: level.id })
  const another = await create()
  const source = await create({ labels: ['сверка'], remaining_seconds: 3600 })
  const url = path(source.id),
    convert = url + '/convert'
  const input = { type_id: sub, parent_id: parent.id, status_id: source.status.id, fields: {} }
  assert.equal(
    (await anna.send(url + '/comments', post({ body: 'Проверено', visibility: 'SHARED' }))).statusCode,
    201,
  )
  assert.equal((await anna.send(convert, post({ type_id: sub }, 1))).statusCode, 422)
  assert.equal((await anna.send(convert, post(input))).statusCode, 428)
  assert.equal((await elena.send(convert, post(input, 1))).statusCode, 403)
  assert.equal((await ivan.send(convert, post(input, 1))).statusCode, 422)
  const plan = await preview(source.id, input)
  assert.equal(plan.changes_security, true)
  assert.equal(plan.requires_confirmation, true)
  assert.equal((await anna.send(convert, post(input, 1))).statusCode, 409)
  assert.equal(
    (await anna.send(convert, post({ ...input, parent_id: another.id, confirmation: plan.confirmation }, 1)))
      .statusCode,
    409,
  )
  assert.equal((await elena.send(url)).statusCode, 200)
  const command = post({ ...input, confirmation: plan.confirmation }, 1)
  const response = await anna.send(convert, command)
  assert.equal(response.statusCode, 200, response.body)
  assert.deepEqual((await anna.send(convert, command)).json(), response.json())
  assert.equal(response.json().parent_id, parent.id)
  assert.equal(response.json().security_level_id, level.id)
  assert.equal((await elena.send(url)).statusCode, 404)
  const promote = { type_id: type('TASK'), parent_id: null }
  const plan2 = await preview(source.id, promote)
  assert.equal(plan2.changes_security, false)
  const saved = await anna.send(convert, post({ ...promote, confirmation: plan2.confirmation }, 2))
  assert.equal(saved.statusCode, 200, saved.body)
  const result = saved.json<IssueDetail>()
  assert.deepEqual(
    [
      result.key,
      result.id,
      result.version,
      result.security_level_id,
      result.parent_id,
      result.description,
      result.remaining_seconds,
      result.labels,
    ],
    [source.key, source.id, 3, level.id, null, source.description, 3600, ['сверка']],
  )
  assert.equal((await elena.send(url)).statusCode, 404)
  assert.equal((await anna.send(url + '/comments')).json().data[0].body, 'Проверено')
  assert.equal(
    (await anna.send(url + '/history'))
      .json()
      .data.filter((h: { action: string }) => h.action === 'issue.converted').length,
    2,
  )
  await withTenant(db, smoke.north, async (tx) => {
    assert.equal(
      (
        await tx
          .selectFrom('outbox_events')
          .select('id')
          .where('event_type', '=', 'issue.converted')
          .execute()
      ).length,
      2,
    )
    assert.equal(
      (await tx.selectFrom('issue_keys').select('key').where('issue_id', '=', source.id).execute()).length,
      1,
    )
  })
})

test('W1-05 B3-02: validate every existing child and the destination workflow without bypassing a transition', async (t) => {
  const { anna, create, sub, type, settings } = await setup(t)
  const parent = await create(),
    other = await create()
  const child = await create({ type_id: sub, parent_id: parent.id })
  const url = path(parent.id) + '/convert'
  for (const input of [
    { type_id: sub, parent_id: other.id },
    { type_id: sub, parent_id: parent.id },
    { type_id: type('EPIC') },
    { type_id: type('TASK'), parent_id: child.id },
    { type_id: randomUUID() },
    { type_id: type('TASK'), status_id: randomUUID() },
    { type_id: type('TASK'), status_id: settings.statuses.find((s) => s.category === 'DONE')!.id },
  ]) {
    const res = await anna.send(url, post(input, 1))
    assert.equal(res.statusCode, 422, res.body)
  }
  const options = await anna.send(url + '/options?type_id=' + type('TASK'))
  assert.equal(options.statusCode, 200, options.body)
  assert.ok(options.json().statuses.some((s: { id: string }) => s.id === parent.status.id))
  const success = await anna.send(url, post({ type_id: type('TASK') }, 1))
  assert.equal(success.statusCode, 200, success.body)
  assert.equal(success.json().children[0].id, child.id)
  assert.equal(success.json().status.id, parent.status.id)
  assert.equal((await anna.send(url, post({ type_id: type('BUG') }, 1))).statusCode, 412)
})

test('W1-05 B3-05: target requirements, defaults, dormant values and a fresh preview after schema edits', async (t) => {
  const { anna, create, type, preview } = await setup(t)
  const add = async (
    name: string,
    type_id: string,
    required = false,
    default_value: string | null = null,
  ) => {
    const res = await anna.send(
      project + '/fields',
      post({
        name,
        kind: 'TEXT',
        options: [],
        read_roles: ['project_admin', 'member'],
        write_roles: ['project_admin', 'member'],
        contexts: [
          {
            project_id: null,
            type_id,
            default_value,
            screens: ['CREATE', 'EDIT', 'VIEW'].map((operation, position) => ({
              operation,
              position,
              required: required && operation === 'CREATE',
            })),
          },
        ],
      }),
    )
    assert.equal(res.statusCode, 201, res.body)
    return res.json().id
  }
  const prior = await add('Причина', type('BUG'))
  const needed = await add('План', type('TASK'), true)
  const source = await create({ custom_fields: { [prior]: 'Отказ на кассе' } })
  const url = path(source.id) + '/convert'
  const params = { type_id: type('TASK') }
  const failure = await anna.send(url, post(params, 1))
  assert.equal(failure.statusCode, 422, failure.body)
  assert.equal(failure.json().errors[0].field, 'custom_fields.' + needed)
  const cmd = { ...params, fields: { custom_fields: { [needed]: 'Проверить чек' } } }
  const first = await preview(source.id, cmd)
  assert.deepEqual(first.hidden_fields, ['Причина'])
  assert.equal(first.requires_confirmation, true)
  const added = await add('Канал', type('TASK'), true, 'Касса')
  assert.equal((await anna.send(url, post({ ...cmd, confirmation: first.confirmation }, 1))).statusCode, 409)
  const confirmed = await preview(source.id, cmd)
  const saved = await anna.send(url, post({ ...cmd, confirmation: confirmed.confirmation }, 1))
  assert.equal(saved.statusCode, 200, saved.body)
  const fields = saved.json<IssueDetail>().custom_fields
  assert.equal(fields.find((f) => f.id === needed)?.value, 'Проверить чек')
  assert.equal(fields.find((f) => f.id === added)?.value, 'Касса')
  assert.ok(!JSON.stringify(fields).includes('Отказ на кассе'))
  const revert = { type_id: type('BUG') }
  const plan = await preview(source.id, revert)
  const restored = await anna.send(url, post({ ...revert, confirmation: plan.confirmation }, 2))
  assert.equal(restored.statusCode, 200, restored.body)
  assert.equal(restored.json().custom_fields[0].value, 'Отказ на кассе')
})

test('W1-05 A3-03: concurrent cross-demotion cannot create a cycle', async (t) => {
  const { anna, create, sub } = await setup(t)
  const a = await create(),
    b = await create()
  const results = await Promise.all([
    anna.send(path(a.id) + '/convert', post({ type_id: sub, parent_id: b.id }, 1)),
    anna.send(path(b.id) + '/convert', post({ type_id: sub, parent_id: a.id }, 1)),
  ])
  assert.equal(results.filter((r) => r.statusCode === 200).length, 1)
  assert.ok(results.every((r) => [200, 409, 422].includes(r.statusCode)))
  const aa = (await anna.send(path(a.id))).json()
  const bb = (await anna.send(path(b.id))).json()
  assert.equal([aa, bb].filter((x) => x.parent_id !== null).length, 1)
})

test('W1-05 B1-05 A3-04: changing the inherited audience cannot silently drop an assignee or reuse an unrelated decision', async (t) => {
  const { anna, ivan, create, sub, preview } = await setup(t)
  const level = (
    await anna.send(
      project + '/security-levels',
      post({ name: 'Только руководители', members: [{ role: 'project_admin' }] }),
    )
  ).json()
  const closed = await create({ security_level_id: level.id })
  const open = await create()
  const source = await create({ assignee_id: smoke.ivan })
  const url = path(source.id) + '/convert'
  const input = { type_id: sub, parent_id: closed.id }
  const bad = await anna.send(url + '/preview', { ...post(input), noKey: true })
  assert.equal(bad.statusCode, 422)
  assert.equal(bad.json().errors[0].field, 'assignee_id')
  const corrected = { ...input, fields: { assignee_id: null } }
  const plan = await preview(source.id, corrected)
  assert.equal(
    (
      await anna.send(
        url,
        post({ ...corrected, fields: { assignee_id: smoke.anna }, confirmation: plan.confirmation }, 1),
      )
    ).statusCode,
    409,
  )
  assert.equal(
    (await anna.send(url, post({ ...corrected, confirmation: plan.confirmation }, 1))).statusCode,
    200,
  )
  assert.equal((await ivan.send(url + '/options?type_id=' + smokeProjects.bug)).statusCode, 404)
  const visible = await create({ security_level_id: level.id })
  const widening = { type_id: sub, parent_id: open.id }
  assert.equal((await anna.send(path(visible.id) + '/convert', post(widening, 1))).statusCode, 409)
  assert.equal((await ivan.send(path(visible.id))).statusCode, 404)
})
