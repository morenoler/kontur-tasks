import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { sql } from 'kysely'
import { apiFixture, smoke, Browser } from '../fixtures/api.js'
import { setup as workflowSetup } from '../fixtures/workflow.js'
import { temporaryDatabase } from '../fixtures/database.js'
import { createServer } from '../../apps/api/src/server.js'
import { readConfig } from '../../packages/adapters/src/config.js'
import { Telemetry } from '../../packages/adapters/src/observability.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedSmoke } from '../../packages/db/src/seed.js'
import { seedProjects, smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import type {
  SandboxInput,
  SandboxOptions,
  SandboxPackage,
  SandboxPreview,
  SandboxPublished,
} from '../../packages/contracts/src/sandbox.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import type { PermissionScheme } from '../../packages/contracts/src/policy.js'

const project = '/projects/' + p.north
const permissions = project + '/permission-scheme'
const request = { project_id: p.north }
const target = '/sandbox/options?project_id=' + p.north
const preview = '/sandbox/preview'
const packet = '/sandbox/export'
const publish = (id: string) => '/sandbox/' + id + '/publish'
const post = (body: unknown, version?: number) => ({
  method: 'POST' as const,
  key: randomUUID(),
  body,
  version,
})
const put = (body: unknown, version = 1) => ({ ...post(body, version), method: 'PUT' as const })
const patch = (body: unknown, version = 1) => ({ ...post(body, version), method: 'PATCH' as const })
const confirmation = () => post({ confirm: true }, 1)
const ok = async <T>(user: Browser, path: string, options?: Parameters<Browser['send']>[1], code = 200) => {
  const response = await user.send(path, options)
  assert.equal(response.statusCode, code, response.statusCode === code ? '' : response.body)
  return response.json<T>()
}
async function live(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const owner = await f.login('owner@north.test')
  const options = await ok<SandboxOptions>(anna, target)
  const source = await ok<SandboxPackage>(anna, packet, post(request))
  return { ...f, anna, ivan, owner, options, source }
}

async function isolated(t: TestContext) {
  const cluster = await temporaryDatabase()
  t.after(cluster.close)
  const secret = () => randomBytes(32).toString('hex')
  const config = readConfig({
    ...process.env,
    DATABASE_URL: cluster.config.DATABASE_URL,
    SESSION_SECRET: secret(),
    METRICS_TOKEN: secret(),
    S3_ACCESS_KEY: secret(),
    S3_SECRET_KEY: secret(),
    S3_BUCKET: 'sandbox-tests',
    MAIL_MODE: 'file',
    SANDBOX_ENABLED: 'true',
    RELEASE_CHANNEL: 'preview',
    IDENTITY_REALMS: undefined,
    INTEGRATION_MASTER_KEY: undefined,
    INTEGRATION_ALLOWED_HOSTS: '',
    VAPID_PRIVATE_KEY: undefined,
    VAPID_PUBLIC_KEY: undefined,
    SMTP_PASSWORD: undefined,
    SMTP_USER: undefined,
  })
  const password = secret()
  await seedSmoke(cluster.db, config, password)
  await seedProjects(cluster.db, config)
  const { app, server } = await createServer({
    ...cluster,
    config,
    staticRoot: false,
    telemetry: new Telemetry(() => {}),
  })
  t.after(() => app.close())
  const anna = await new Browser(server, config.WEB_ORIGIN).login('anna@north.test', password)
  const options = await ok<SandboxOptions>(anna, target)
  return { ...cluster, config, server, anna, options }
}

function map(source: SandboxPackage, options: SandboxOptions): SandboxInput {
  return {
    project_id: options.project_id,
    package: source,
    status_map: source.workflow.states.map(({ code }) => ({
      code,
      status_id: options.statuses.find((s) => s.code === code)!.id,
    })),
    role_map: source.roles.map((from) => ({ from, to: from })),
  }
}

test('X3-04 AC-X3-01: перенос схемы между отдельными базами, подтверждение публикации и отсутствие ключей подключения', async (t) => {
  const main = await live(t)
  const sand = await isolated(t)
  const { anna, options } = main
  assert.equal(options.channel, 'stable')
  assert.equal(sand.options.channel, 'preview')
  assert.equal(sand.options.sandbox, true)
  assert.notEqual(sand.db, main.db)
  for (const key of [
    'DATABASE_URL',
    'S3_BUCKET',
    'SESSION_SECRET',
    'S3_ACCESS_KEY',
    'METRICS_TOKEN',
  ] as const)
    assert.ok(main.config[key] !== sand.config[key], key)
  const foreign = new Browser(sand.server, sand.config.WEB_ORIGIN)
  foreign.cookie = anna.cookie
  assert.equal((await foreign.send(target)).statusCode, 401)
  main.config.INTEGRATION_ALLOWED_HOSTS = 'hooks.example.org'
  const connection = await ok<{ id: string; signing_secret: string }>(
    anna,
    '/connections',
    post({
      name: 'Секрет поставки',
      provider: 'WEBHOOK',
      external_account: 'service',
      endpoint: 'https://hooks.example.org/send',
      scopes: ['read', 'send', 'write'],
      project_ids: [p.north],
    }),
    201,
  )
  const custom = { subject: { user_id: smoke.ivan }, action: 'issue.delete', effect: 'DENY' }
  const delegated = { subject: { role: 'member' }, action: 'issue.archive', effect: 'ALLOW' }
  await ok(anna, permissions, put({ bindings: [], grants: [custom, delegated] }))
  const source = await ok<SandboxPackage>(anna, packet, post(request))
  const output = JSON.stringify(source)
  for (const value of [
    connection.signing_secret,
    connection.id,
    'hooks.example.org',
    'Секрет поставки',
    smoke.ivan,
    p.north,
    smoke.north,
    'anna@north.test',
  ])
    assert.ok(!output.includes(value))
  assert.doesNotMatch(output, /[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-/i)
  assert.equal(source.grants.length, 1)
  const transfer = map(source, sand.options)
  assert.notDeepEqual(transfer.status_map, map(source, options).status_map)
  const check = await ok<SandboxPreview>(sand.anna, preview, post(transfer))
  assert.ok(check.valid, JSON.stringify(check.errors))
  assert.deepEqual(check.changes, { workflow: false, roles: true, navigation: false })
  assert.equal((await ok<PermissionScheme>(sand.anna, permissions)).version, 1)
  await ok(sand.anna, publish(check.id), confirmation())
  assert.deepEqual((await ok<PermissionScheme>(sand.anna, permissions)).grants, [delegated])
  const local = await ok<SandboxPackage>(sand.anna, packet, post(request))
  local.navigation.start_view = 'calendar'
  local.workflow.transitions.push({
    code: 'FAST_TRACK',
    from: 'TODO',
    to: 'REVIEW',
    conditions: [
      { op: 'role', role: 'member' },
      { op: 'has_field', field: 'due_date' },
    ],
    actions: [{ op: 'flag', value: true }],
    resolution_required: false,
  })
  local.grants[0]!.effect = 'DENY'
  const rehearsal = await ok<SandboxPreview>(sand.anna, preview, post(map(local, sand.options)))
  assert.ok(rehearsal.valid, JSON.stringify(rehearsal.errors))
  await ok(sand.anna, publish(rehearsal.id), confirmation())
  const modified = await ok<SandboxPackage>(sand.anna, packet, post(request))
  assert.deepEqual(modified, local)
  assert.deepEqual(await ok(anna, packet, post(request)), source)
  const proposed = await ok<SandboxPreview>(anna, preview, post(map(modified, options)))
  assert.ok(proposed.valid, JSON.stringify(proposed.errors))
  assert.deepEqual(proposed.changes, { workflow: true, roles: true, navigation: true })
  assert.ok(proposed.warnings.includes('SOURCE_PREVIEW'))
  assert.ok(proposed.warnings.includes('TRANSITION_CODES'))
  assert.ok(proposed.warnings.includes('KEEP_LOCAL_IDENTITIES'))
  assert.deepEqual(await ok(anna, packet, post(request)), source)
  assert.equal((await anna.send(publish(proposed.id), post({ confirm: false }, 1))).statusCode, 422)
  assert.equal((await anna.send(publish(proposed.id), post({ confirm: true }))).statusCode, 428)
  const confirm = confirmation()
  const published = await ok<SandboxPublished>(anna, publish(proposed.id), confirm)
  assert.equal(published.version, 2)
  assert.deepEqual(await ok(anna, publish(proposed.id), confirm), published)
  assert.equal((await anna.send(publish(proposed.id), confirmation())).statusCode, 412)
  assert.equal((await ok<ProjectDetail>(anna, project)).start_view, 'calendar')
  const after = await ok<SandboxPackage>(anna, packet, post(request))
  assert.deepEqual(after.workflow, modified.workflow)
  assert.deepEqual((await ok<PermissionScheme>(anna, permissions)).grants, [
    custom,
    { ...delegated, effect: 'DENY' },
  ])
  const records = async (db: typeof main.db) =>
    withTenant(db, smoke.north, async (tx) => ({
      plans: await tx.selectFrom('sandbox_transfers').selectAll().execute(),
      connections: await tx.selectFrom('connections').select('id').execute(),
      log: await tx.selectFrom('audit_log').selectAll().where('action', 'like', 'sandbox.%').execute(),
    }))
  const real = await records(main.db),
    copy = await records(sand.db)
  assert.deepEqual(real.connections, [{ id: connection.id }])
  assert.deepEqual(copy.connections, [])
  assert.equal(real.log.filter((e) => e.action === 'sandbox.published').length, 1)
  assert.ok(!JSON.stringify([real, copy]).includes(connection.signing_secret))
})

test('X3-04: неполные соответствия, опасные изменения прав и несогласованные схемы не публикуются', async (t) => {
  const { anna, ivan, owner, options, source } = await live(t)
  const input = map(source, options)
  assert.equal((await ivan.send(target)).statusCode, 403)
  assert.equal((await owner.send(target)).statusCode, 404)
  assert.equal((await ivan.send(packet, post(request))).statusCode, 403)
  assert.equal((await ivan.send(preview, post(input))).statusCode, 403)
  for (const disallowed of [
    { format: 2 },
    { connections: [{ api_key: 'отклонить' }] },
    { users: [smoke.ivan] },
    {
      workflow: {
        ...source.workflow,
        transitions: [
          {
            ...source.workflow.transitions[0],
            actions: [{ op: 'set', field_id: randomUUID(), value: 'значение' }],
          },
        ],
      },
    },
  ])
    assert.equal(
      (await anna.send(preview, post({ ...input, package: { ...source, ...disallowed } }))).statusCode,
      422,
    )
  const reject = async (change: (body: SandboxInput) => void, reason: string) => {
    const value = structuredClone(input)
    change(value)
    const result = await ok<SandboxPreview>(anna, preview, post(value))
    assert.equal(result.valid, false, reason)
    assert.ok(
      result.errors.some((e) => e.code === reason),
      JSON.stringify(result.errors),
    )
    assert.equal((await anna.send(publish(result.id), confirmation())).statusCode, 409)
  }
  await reject((v) => {
    v.status_map = []
  }, 'MAPPING_REQUIRED')
  await reject((v) => {
    v.role_map = []
  }, 'MAPPING_REQUIRED')
  await reject((v) => {
    v.status_map[0]!.status_id = randomUUID()
  }, 'INVALID_MAPPING')
  await reject((v) => {
    v.status_map.push(v.status_map[0]!)
  }, 'DUPLICATE')
  await reject((v) => {
    v.package.project_kind = 'BUSINESS'
  }, 'PROJECT_KIND')
  await reject((v) => {
    v.package.workflow.transitions[0]!.from = 'UNEXPECTED'
  }, 'UNKNOWN_STATE')
  await reject((v) => {
    v.package.workflow.transitions[0]!.conditions = [{ op: 'role', role: 'guest' }]
  }, 'UNKNOWN_ROLE')
  await reject((v) => {
    v.package.workflow.transitions[0]!.actions = [
      { op: 'flag', value: true },
      { op: 'flag', value: true },
    ]
  }, 'INVALID_GRAPH')
  await reject((v) => {
    v.package.workflow.states[1]!.initial = true
  }, 'ONE_INITIAL')
  await reject((v) => {
    v.package.exclusions.push('CUSTOM_FIELDS')
  }, 'UNSUPPORTED_CUSTOM_FIELDS')
  await reject((v) => {
    v.package.exclusions.push('APPROVALS')
  }, 'UNSUPPORTED_APPROVALS')
  await reject((v) => {
    v.package.grants.push({ role: 'agent', action: 'issue.edit', effect: 'ALLOW' })
  }, 'UNKNOWN_ROLE')
  await reject((v) => {
    v.package.grants.push({ role: 'project_admin', action: 'project.configure', effect: 'DENY' })
  }, 'AUTHOR_ACCESS')
  await reject((v) => {
    v.package.grants.push({ role: 'member', action: 'issue.delete', effect: 'ALLOW' })
    v.package.grants.push(v.package.grants[0]!)
  }, 'INVALID_POLICY')
  assert.deepEqual(await ok(anna, packet, post(request)), source)
  assert.equal((await ok<PermissionScheme>(anna, permissions)).version, 1)
})

test('X3-04: версия цели, срок плана, повтор команды и защита контекста автора', async (t) => {
  const { anna, owner, options, source, db } = await live(t)
  const input = map(source, options)
  const check = post(input)
  const plan = await ok<SandboxPreview>(anna, preview, check)
  assert.deepEqual(await ok(anna, preview, check), plan)
  assert.deepEqual(plan.changes, { workflow: false, roles: false, navigation: false })
  assert.equal((await owner.send(publish(plan.id), confirmation())).statusCode, 404)
  owner.tenant = smoke.south
  assert.equal((await owner.send(publish(plan.id), confirmation())).statusCode, 404)
  await ok(anna, project, patch({ name: 'Доставка' }))
  assert.equal((await anna.send(publish(plan.id), confirmation())).statusCode, 412)
  const expired = await ok<SandboxPreview>(anna, preview, post(input))
  await withTenant(db, smoke.north, (tx) =>
    sql`update public.sandbox_transfers set expires_at=now()-interval '1 minute' where id=${expired.id}::uuid`.execute(
      tx,
    ),
  )
  assert.equal((await anna.send(publish(expired.id), confirmation())).statusCode, 410)
  const stale = await ok<SandboxPreview>(anna, preview, post(input))
  await ok(anna, permissions, put({ bindings: [], grants: [] }))
  assert.equal((await anna.send(publish(stale.id), confirmation())).statusCode, 412)
  const latest = await ok<SandboxPreview>(anna, preview, post(input))
  const results = await Promise.all([
    anna.send(publish(latest.id), confirmation()),
    anna.send(publish(latest.id), confirmation()),
  ])
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 412])
  assert.deepEqual(await ok(anna, packet, post(request)), source)
})

test('X3-04: статусы исключённого этапа нужно явно заменить перед миграцией задач', async (t) => {
  const { anna, options, source } = await live(t)
  const input = map(source, options)
  const review = options.statuses.find((s) => s.code === 'REVIEW')!.id
  const doing = options.statuses.find((s) => s.code === 'DOING')!.id
  input.package.workflow.states = input.package.workflow.states.filter((s) => s.code !== 'REVIEW')
  input.package.workflow.transitions = input.package.workflow.transitions.filter(
    (s) => s.from !== 'REVIEW' && s.to !== 'REVIEW',
  )
  input.package.workflow.transitions.push({
    from: 'DOING',
    to: 'DONE',
    code: 'COMPLETE',
    conditions: [],
    actions: [],
    resolution_required: true,
  })
  input.status_map = input.status_map.filter((s) => s.code !== 'REVIEW')
  const incomplete = await ok<SandboxPreview>(anna, preview, post(input))
  assert.equal(incomplete.valid, false)
  assert.deepEqual(incomplete.missing, [review])
  assert.equal((await anna.send(publish(incomplete.id), confirmation())).statusCode, 409)
  input.replacements = [{ from_status_id: review, to_status_id: doing }]
  const valid = await ok<SandboxPreview>(anna, preview, post(input))
  assert.ok(valid.valid, JSON.stringify(valid.errors))
  await ok(anna, publish(valid.id), confirmation())
  assert.equal((await ok<SandboxOptions>(anna, target)).active_status_ids.includes(review), false)
})

test('X3-04: тестовый экземпляр блокирует вебхуки, сетевые адаптеры, внешние действия и загрузку реальных настроек', async (t) => {
  const { anna, config, server } = await isolated(t)
  const browser = new Browser(server, config.WEB_ORIGIN)
  const hook = await browser.send('/api/v1/hooks/' + randomUUID(), post({}))
  assert.equal(hook.statusCode, 403, hook.body)
  assert.equal(hook.json().code, 'FEATURE_DISABLED')
  const scim = await browser.send('/scim/v2/Users', {
    headers: { authorization: 'Bearer test', origin: undefined },
  })
  assert.equal(scim.statusCode, 403)
  const blocked = ['INTEGRATIONS', 'IDENTITY', 'AI', 'CHANNELS']
  for (const path of ['/features', '/organization/features']) {
    const settings = await ok<{ modules: string[] }>(anna, path)
    assert.ok(settings.modules.includes('SANDBOX'))
    for (const module of blocked) assert.ok(!settings.modules.includes(module))
  }
  const enabled = await ok<{ modules: string[] }>(anna, '/organization/features', put({ profile: 'SCALE' }))
  for (const module of blocked) assert.ok(!enabled.modules.includes(module))
  for (const path of ['/connections', '/oidc', '/push-subscription']) {
    const response = await anna.send(path, { headers: { 'x-administrative-export': '1' } })
    assert.equal(response.statusCode, 403)
    assert.equal(response.json().code, 'FEATURE_DISABLED')
  }
  const rule = post({
    name: 'Экспорт',
    trigger: { event: 'webhook.received' },
    scope: { kind: 'PROJECT', project_id: p.north },
    nodes: [{ kind: 'comment', id: 'a', next: null, visibility: 'SHARED', body: 'Текст' }],
  })
  assert.equal((await anna.send('/rules', rule)).json().code, 'FEATURE_DISABLED')
  const report = post({
    report: 'DELIVERY',
    source_type: 'PROJECT',
    source_id: p.north,
    from: '2027-01-01',
    to: '2027-01-03',
    timezone: 'UTC',
  })
  assert.equal((await anna.send('/reports/query', report)).json().code, 'FEATURE_DISABLED')
  const notes = post({
    format: 'MARKDOWN',
    fields: ['key'],
    group_by: 'TYPE',
    destination: { connection_id: randomUUID(), space: 'DOC' },
  })
  assert.equal(
    (await anna.send('/releases/' + randomUUID() + '/notes', notes)).json().code,
    'FEATURE_DISABLED',
  )
  const base = {
    ...process.env,
    DATABASE_URL: config.DATABASE_URL,
    SANDBOX_ENABLED: 'true',
    MAIL_MODE: 'file',
  }
  for (const settings of [
    { MAIL_MODE: 'smtp' },
    { IDENTITY_REALMS: '[]' },
    { INTEGRATION_MASTER_KEY: randomBytes(32).toString('hex') },
    { INTEGRATION_ALLOWED_HOSTS: 'hooks.example.org' },
    { SMTP_USER: 'mail', SMTP_PASSWORD: 'test' },
    { WEB_ORIGIN: 'https://example.org' },
    { S3_ENDPOINT: 'https://example.org' },
    { CLAMAV_HOST: 'example.org' },
  ])
    assert.throws(() => readConfig({ ...base, ...settings }))
})

test('X3-04: общая схема меняется только в выбранном проекте, соседняя команда остаётся на прежней редакции', async (t) => {
  const { p: first, project, anna } = await workflowSetup(t, true)
  const next = await project('OTHER', first.scheme_id)
  const get = (id: string) => ok<SandboxPackage>(anna, packet, post({ project_id: id }))
  const options = await ok<SandboxOptions>(anna, '/sandbox/options?project_id=' + first.id)
  const source = await get(first.id)
  source.workflow.transitions[0]!.conditions.push({ op: 'permission', action: 'issue.edit' })
  const result = await ok<SandboxPreview>(anna, preview, post(map(source, options)))
  assert.ok(result.valid)
  assert.ok(result.warnings.includes('LOCAL_COPY'))
  await ok(anna, publish(result.id), confirmation())
  assert.deepEqual(await get(first.id), source)
  assert.notDeepEqual(await get(next.id), source)
  assert.equal((await ok<ProjectDetail>(anna, '/projects/' + first.id)).management_mode, 'TEAM')
  assert.equal((await ok<ProjectDetail>(anna, '/projects/' + next.id)).management_mode, 'COMPANY')
})

test('X3-04: одобрения с личными назначениями и значения пользовательских полей исключаются без ослабления локальных ограничений', async (t) => {
  const { p: current, anna, draft, status } = await workflowSetup(t)
  const packetInput = post({ project_id: current.id })
  const options = await ok<SandboxOptions>(anna, '/sandbox/options?project_id=' + current.id)
  const safe = await ok<SandboxPackage>(anna, packet, packetInput)
  const field = async (name: string) => {
    const roles = ['member', 'project_admin']
    const screens = [
      { operation: 'VIEW', position: 1, required: false },
      { operation: 'TRANSITION', position: 1, required: false },
    ]
    return (
      await ok<{ id: string }>(
        anna,
        '/projects/' + current.id + '/fields',
        post({
          kind: 'TEXT',
          name,
          options: [],
          read_roles: roles,
          write_roles: roles,
          contexts: [{ project_id: null, type_id: null, default_value: null, screens }],
        }),
        201,
      )
    ).id
  }
  const internal = await field('Номер договора')
  const note = await field('Внутренняя отметка')
  const d = await draft()
  const draftPath = '/drafts/' + d.id
  const secret = 'Частный номер договора'
  const first = d.graph.transitions.find((tr) => tr.code === 'TODO_DOING')!
  first.name = 'Имя клиента'
  first.actions.items = [{ op: 'set', field_id: internal, value: secret }]
  first.conditions.all = [{ op: 'has_field', field: internal }]
  first.form.fields = [{ id: note, required: false }]
  const review = d.graph.states.find((s) => s.status_id === status('REVIEW'))!
  review.approval = {
    policy: 'ALL',
    voters: [smoke.anna],
    approve: { code: 'REVIEW_DONE', resolution_id: current.resolutions[0]!.id },
    reject: { code: 'REVIEW_DOING' },
    cancel: [],
  }
  await ok(anna, draftPath, patch({ graph: d.graph }, d.version))
  await ok(anna, draftPath + '/publish', post({}, d.version + 1))
  const excluded = await ok<SandboxPackage>(anna, packet, post({ project_id: current.id }))
  for (const value of [internal, note, secret, smoke.anna, first.name])
    assert.ok(!JSON.stringify(excluded).includes(value))
  assert.ok(excluded.exclusions.includes('APPROVALS'))
  assert.ok(excluded.exclusions.includes('CUSTOM_FIELDS'))
  const transfer = await ok<SandboxPreview>(anna, preview, post(map(excluded, options)))
  assert.equal(transfer.valid, false)
  const reverse = await ok<SandboxPreview>(anna, preview, post(map(safe, options)))
  assert.equal(reverse.valid, false)
  assert.ok(reverse.errors.some((e) => e.code === 'TARGET_LOCAL_RULES'))
})

test('X3-04: перенос отдельной роли сохраняет локальные запреты для несопоставленных ролей', async (t) => {
  const { anna, options, source } = await live(t)
  const untouched = { subject: { role: 'viewer' }, action: 'issue.watch', effect: 'DENY' }
  await ok(anna, permissions, put({ bindings: [], grants: [untouched] }))
  source.roles = ['member']
  source.grants = [{ role: 'member', action: 'issue.delete', effect: 'DENY' }]
  const input = map(source, options)
  const plan = await ok<SandboxPreview>(anna, preview, post(input))
  assert.ok(plan.valid)
  await ok(anna, publish(plan.id), confirmation())
  const local = await ok<PermissionScheme>(anna, permissions)
  assert.deepEqual(local.grants, [
    untouched,
    { subject: { role: 'member' }, action: 'issue.delete', effect: 'DENY' },
  ])
})
