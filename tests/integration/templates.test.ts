import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke } from '../fixtures/api.js'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import type { FieldConfiguration } from '../../packages/contracts/src/fields.js'
import { withTenant } from '../../packages/db/src/index.js'
const post = (body: unknown) => ({ method: 'POST' as const, body, key: randomUUID() })
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test')
  const add = async (key: string, template: string, more: Record<string, unknown> = {}) => {
    const cmd = post({
      key,
      template,
      name: 'Отдел ' + key,
      kind: ['SCRUM', 'KANBAN', 'BLANK'].includes(template) ? 'SOFTWARE' : 'BUSINESS',
      ...more,
    })
    const res = await anna.send('/projects', cmd)
    assert.equal(res.statusCode, 201, res.body)
    const project = res.json<ProjectDetail>()
    assert.equal(project.template, template)
    assert.equal(project.template_revision, 1)
    assert.equal((await anna.send('/projects', cmd)).json().id, project.id)
    return project
  }
  return { ...f, anna, ivan, add }
}
test('B2-02 B2-01: six project templates seed independent schemes, types, workflow, board and navigation', async (t) => {
  const { anna, add, db } = await setup(t)
  const cases = [
    ['BLANK', 'TASK', 'TODO', 'BASIC', 'summary'],
    ['SCRUM', 'STORY', 'TODO', 'SCRUM', 'board'],
    ['KANBAN', 'TASK', 'TODO', 'KANBAN', 'board'],
    ['MARKETING', 'CAMPAIGN', 'BRIEF', 'KANBAN', 'board'],
    ['RECRUITING', 'CANDIDATE', 'APPLICATION', 'KANBAN', 'list'],
    ['PROCUREMENT', 'PURCHASE', 'REQUESTED', 'KANBAN', 'list'],
  ] as const
  const schemes = new Set<string>()
  for (const [template, code, initial, kind, start] of cases) {
    const p = await add(template.slice(0, 6), template)
    assert.equal(p.management_mode, 'TEAM')
    assert.ok(p.scheme_id)
    assert.equal(p.scheme_revision, 1)
    schemes.add(p.scheme_id)
    if (template === 'BLANK')
      assert.deepEqual(
        p.types.map((t) => t.code),
        ['TASK'],
      )
    const type = p.types.find((t) => t.code === code)!
    assert.ok(type)
    assert.equal(p.start_view, start)
    assert.deepEqual((p.settings.tabs as string[]).slice().sort(), [
      'backlog',
      'board',
      'calendar',
      'list',
      'releases',
      'reports',
      'summary',
      'timeline',
    ])
    const config = await anna.send(
      '/projects/' + p.id + '/configuration?type_id=' + type.id + '&operation=CREATE',
    )
    assert.equal(config.statusCode, 200, config.body)
    assert.equal(config.json().initial_status_id, p.statuses.find((s) => s.code === initial)!.id)
    const board = await withTenant(db, smoke.north, (tx) =>
      tx.selectFrom('boards').select('kind').where('id', '=', p.board_id).executeTakeFirstOrThrow(),
    )
    assert.equal(board.kind, kind)
    if (template !== 'PROCUREMENT') {
      const result = await anna.send(
        '/projects/' + p.id + '/issues',
        post({ summary: 'Новая задача', type_id: type.id }),
      )
      assert.equal(result.statusCode, 201, result.body)
      const issue = result.json<IssueDetail>()
      assert.equal(issue.status.code, initial)
      assert.ok((await anna.send('/issues/' + issue.id + '/transitions')).json().data.length)
    }
  }
  assert.equal(schemes.size, 6)
  const second = await add('CM2', 'MARKETING')
  const first = (await anna.send('/projects/by-key/MARKET')).json()
  assert.deepEqual(second.statuses, first.statuses)
  assert.notEqual(second.scheme_id, first.scheme_id)
})
test('B2-02 B3-05 W1-01: procurement validates amount, currency and approver before allocating the first key', async (t) => {
  const { anna, add } = await setup(t)
  const p = await add('BUY', 'PROCUREMENT')
  const type_id = p.types.find((t) => t.code === 'PURCHASE')!.id
  const root = '/projects/' + p.id
  const config = (
    await anna.send(root + '/configuration?type_id=' + type_id + '&operation=CREATE')
  ).json<FieldConfiguration>()
  const fields = config.fields
  assert.deepEqual(
    fields.map((f) => [f.name, f.kind, f.required]),
    [
      ['Сумма', 'NUMBER', true],
      ['Валюта', 'SINGLE_SELECT', true],
      ['Согласующий', 'USER', true],
    ],
  )
  const body = { type_id, summary: 'Новый монитор' }
  const err = await anna.send(root + '/issues', post(body))
  assert.equal(err.statusCode, 422)
  assert.equal(err.json().errors.length, 3)
  const [amount, currency, approver] = fields
  const custom_fields = {
    [amount!.id]: 11500,
    [currency!.id]: currency!.options.find((o) => o.name === 'RUB')!.id,
    [approver!.id]: smoke.anna,
  }
  const res = await anna.send(root + '/issues', post({ ...body, custom_fields }))
  assert.equal(res.statusCode, 201, res.body)
  assert.equal(res.json().key, 'BUY-1')
  assert.equal(res.json().custom_fields.length, 3)
  const next = await add('BUY2', 'PROCUREMENT')
  assert.equal(
    (await anna.send('/projects/' + next.id + '/issues', post({ ...body, custom_fields }))).statusCode,
    422,
  )
})
test('B2-02 B1-05: recruiting is private on quick create and protects the default security level from deactivation', async (t) => {
  const { anna, ivan, add } = await setup(t)
  const p = await add('HIRE', 'RECRUITING')
  const root = '/projects/' + p.id
  assert.ok(p.default_security_level_id)
  const disabled = await anna.send('/security-levels/' + p.default_security_level_id, {
    method: 'PATCH',
    version: 1,
    body: { active: false },
  })
  assert.equal(disabled.statusCode, 409)
  const members = [
    { user_id: smoke.anna, role: 'project_admin' },
    { user_id: smoke.ivan, role: 'member' },
  ]
  const grant = await anna.send(root + '/members', { method: 'PUT', version: p.version, body: { members } })
  assert.equal(grant.statusCode, 200, grant.body)
  const type_id = p.types.find((t) => t.code === 'CANDIDATE')!.id
  const create = { type_id, summary: 'Иванов' }
  const issue = await anna.send(root + '/issues', post(create))
  assert.equal(issue.statusCode, 201, issue.body)
  assert.equal(issue.json().security_level_id, p.default_security_level_id)
  assert.equal((await ivan.send('/issues/' + issue.json().id)).statusCode, 404)
  assert.equal((await ivan.send(root + '/issues', post(create))).statusCode, 403)
  assert.equal(
    (await ivan.send(root + '/issues', post({ ...create, security_level_id: null }))).statusCode,
    403,
  )
  assert.ok(!(await ivan.send(root)).body.includes(p.default_security_level_id))
  const sub = await anna.send(
    root + '/issues',
    post({
      summary: 'Перезвонить',
      type_id: p.types.find((t) => t.code === 'SUBTASK')!.id,
      parent_id: issue.json().id,
    }),
  )
  assert.equal(sub.statusCode, 201, sub.body)
  assert.equal(sub.json().security_level_id, p.default_security_level_id)
  assert.equal((await ivan.send('/issues/' + sub.json().id)).statusCode, 404)
})
test('B2-01 B2-02 B3-04: only organization administrators link projects to a shared revision', async (t) => {
  const { anna, ivan, add } = await setup(t)
  const mode = { management_mode: 'COMPANY' }
  const p = await add('DEV', 'SCRUM', mode)
  const local = await add('LOCAL', 'SCRUM')
  const shared = await add('SHARED', 'SCRUM', { ...mode, scheme_id: p.scheme_id })
  assert.equal(p.management_mode, 'COMPANY')
  assert.equal(shared.scheme_id, p.scheme_id)
  assert.equal(shared.scheme_revision, p.scheme_revision)
  assert.notEqual(shared.board_id, p.board_id)
  assert.deepEqual(shared.types, p.types)
  const all = await anna.send('/schemes?management_mode=COMPANY')
  assert.equal(all.statusCode, 200, all.body)
  assert.deepEqual(
    all.json().data.map((s: { id: string }) => s.id),
    [p.scheme_id],
  )
  const draft = { key: 'NEXT', name: 'Команда', template: 'SCRUM', kind: 'SOFTWARE', scheme_id: p.scheme_id }
  assert.equal((await anna.send('/projects', post(draft))).statusCode, 422)
  assert.equal(
    (await anna.send('/projects', post({ ...draft, ...mode, scheme_id: local.scheme_id }))).statusCode,
    404,
  )
  assert.equal((await anna.send('/projects', post({ ...draft, ...mode, template: 'BLANK' }))).statusCode, 422)
  const grants = { grants: [{ subject: { user_id: smoke.ivan }, action: 'project.create', effect: 'ALLOW' }] }
  assert.equal(
    (await anna.send('/organization/grants', { method: 'PUT', body: grants, version: 1 })).statusCode,
    200,
  )
  assert.equal((await ivan.send('/projects', post({ ...draft, ...mode }))).statusCode, 403)
  assert.equal((await ivan.send('/schemes?management_mode=COMPANY')).statusCode, 403)
  assert.equal((await ivan.send('/projects', post({ ...draft, scheme_id: undefined }))).statusCode, 201)
})
