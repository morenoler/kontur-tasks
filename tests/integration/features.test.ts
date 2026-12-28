import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { sql } from 'kysely'
import { apiFixture, smoke } from '../fixtures/api.js'
import { temporaryDatabase } from '../fixtures/database.js'
import { installThrough } from '../fixtures/upgrade.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedSmoke } from '../../packages/db/src/seed.js'
import { seedIssues } from '../../packages/db/src/seed-issues.js'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import {
  changeQuota,
  hasFeature,
  profileSettings,
  updateFeatures,
} from '../../packages/domain/src/features.js'
import { emitEvent } from '../../packages/domain/src/events.js'
import { asMember } from '../../packages/domain/src/context.js'
import {
  moduleCodes,
  presets,
  type ProfileInput,
  type ProfileSettings,
} from '../../packages/contracts/src/features.js'
import { processRules } from '../../apps/worker/src/rules.js'
import { runJobBatch } from '../../apps/worker/src/jobs.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'

const url = '/organization/features'
const project = '/projects/' + p.north
const post = (body: unknown, version?: number) => ({
  method: 'POST' as const,
  key: randomUUID(),
  body,
  version,
})
const put = (body: unknown, version = 1) => ({ ...post(body, version), method: 'PUT' as const })
const patch = (body: unknown, version = 1) => ({ ...post(body, version), method: 'PATCH' as const })
const north = { tenant_id: smoke.north, user_id: smoke.anna, trace_id: randomUUID() }
const custom = (change: Partial<ProfileSettings['limits']>): ProfileInput => ({
  profile: 'CUSTOM',
  modules: [...moduleCodes],
  limits: { ...presets.SCALE.limits, ...change },
})
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedIssues(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const profile = async () => {
    const r = await anna.send(url)
    assert.equal(r.statusCode, 200, r.body)
    return r.json<ProfileSettings>()
  }
  const apply = async (data: ProfileInput, version = 1) => {
    const action = put(data, version)
    const result = await anna.send(url, action)
    assert.equal(result.statusCode, 200, result.body)
    assert.deepEqual((await anna.send(url, action)).json(), result.json())
    assert.equal(result.headers.etag, '"' + (version + 1) + '"')
    return result.json<ProfileSettings>()
  }
  const issue = async () => {
    const response = await anna.send(project + '/issues', post({ summary: 'Тест лимитов', type_id: p.bug }))
    assert.equal(response.statusCode, 201, response.body)
    return response.json().id as string
  }
  return { ...f, anna, ivan, profile, apply, issue }
}

test('X3-02 AC-X3-01: отключение модуля блокирует команды и планировщик, административная выгрузка сохраняет права и аудит', async (t) => {
  const { db, anna, ivan, profile, apply, issue } = await setup(t)
  const baseline = await profile()
  assert.equal(baseline.usage.ACTIVE_USERS, 4)
  assert.deepEqual(baseline.modules, moduleCodes)
  assert.equal((await ivan.send(url)).statusCode, 403)
  assert.equal((await ivan.send(url, put({ profile: 'CORE' }))).statusCode, 403)
  for (const body of [
    { profile: 'CUSTOM' },
    { profile: 'UNKNOWN' },
    { profile: 'TEAM', modules: ['FILES', 'FILES'] },
    custom({ ACTIVE_USERS: -1 }),
  ])
    assert.equal((await anna.send(url, put(body))).statusCode, 422)
  const trigger = await anna.send(
    '/rules',
    post({
      scope: { kind: 'PROJECT', project_id: p.north },
      trigger: { event: 'issue.created' },
      name: 'Включение',
      nodes: [{ id: 'a', kind: 'comment', body: 'После возврата', visibility: 'SHARED', next: null }],
    }),
  )
  const rule = '/rules/' + trigger.json().id
  assert.equal((await anna.send(rule + '/publish', post({}, 1))).statusCode, 200)
  const prior = await issue()
  const core = await apply({ profile: 'CORE' })
  assert.deepEqual(core.limits, presets.CORE.limits)
  assert.deepEqual((await ivan.send('/features')).json(), {
    profile: 'CORE',
    modules: core.modules,
    version: 2,
  })
  assert.equal((await anna.send(url, put({ profile: 'SCALE' }))).statusCode, 412)
  for (const path of [
    rule,
    '/rules?project_id=' + p.north,
    project + '/forms',
    '/push-subscription',
    '/filters/' + randomUUID() + '/subscriptions',
    '/connections',
  ]) {
    const blocked = await anna.send(path)
    assert.equal(blocked.statusCode, 403, path + ' ' + blocked.body)
    assert.equal(blocked.json().code, 'FEATURE_DISABLED')
  }
  const exportRequest = { headers: { 'x-administrative-export': '1' } }
  assert.equal((await ivan.send(rule, exportRequest)).statusCode, 403)
  const accessible = await anna.send(rule, exportRequest)
  assert.equal(accessible.statusCode, 200, accessible.body)
  assert.equal(accessible.json().name, 'Включение')
  assert.equal((await anna.send(rule + '/disable', { ...post({}, 2), ...exportRequest })).statusCode, 403)
  const later = await issue()
  assert.equal(await processRules(db), 0)
  const comments = async (id: string) => (await anna.send('/issues/' + id + '/comments')).json().data
  assert.deepEqual(await comments(prior), [])
  const tenant = await withTenant(db, smoke.south, (tx) =>
    hasFeature(tx, { tenant_id: smoke.south }, 'AUTOMATION'),
  )
  assert.ok(tenant)
  await apply({ profile: 'TEAM' }, core.version)
  await processRules(db)
  assert.equal((await comments(prior)).length, 1)
  assert.equal((await comments(later)).length, 0)
  assert.deepEqual((await anna.send(rule)).json(), accessible.json())
  await withTenant(db, smoke.north, async (tx) => {
    const log = await tx
      .selectFrom('audit_log')
      .select('action')
      .where('action', 'in', ['features.updated', 'feature.export'])
      .orderBy('occurred_at')
      .execute()
    assert.deepEqual(
      log.map((r) => r.action),
      ['features.updated', 'feature.export', 'features.updated'],
    )
  })
})

test('X3-02 AC-X3-01 Q1-08: две транзакции претендуют на последнее списание, повтор ключа и откат не меняют счётчик', async (t) => {
  const { db, apply, profile } = await setup(t)
  await apply(custom({ AI_REQUESTS: 1 }))
  const consume = (ref: string, amount = 1) =>
    withTenant(db, smoke.north, (tx) => changeQuota(tx, north, 'AI_REQUESTS', amount, ref))
  const ids = [randomUUID(), randomUUID()]
  const attempts = await Promise.allSettled(ids.map((key) => consume(key)))
  const winner = attempts.findIndex((r) => r.status === 'fulfilled')
  assert.notEqual(winner, -1)
  assert.deepEqual(attempts[winner], { status: 'fulfilled', value: true })
  const other = attempts[1 - winner]!
  assert.ok(other.status === 'rejected' && other.reason.code === 'QUOTA_EXCEEDED')
  const same = ids[winner]!
  assert.equal(await consume(same), false)
  await assert.rejects(consume(same, 2), { code: 'KEY_REUSED' })
  await assert.rejects(consume('rollback', -2), { code: 'CONFLICT' })
  await assert.rejects(consume('empty', 0), { code: 'VALIDATION_ERROR' })
  await assert.rejects(consume('wrong key'), { code: 'VALIDATION_ERROR' })
  assert.equal((await profile()).usage.AI_REQUESTS, 1)
  const lowered = await apply(custom({ AI_REQUESTS: 0 }), 2)
  assert.equal(lowered.usage.AI_REQUESTS, 1)
  assert.equal(await consume(same), false)
  assert.ok(await consume('correction', -1))
  assert.equal((await profile()).usage.AI_REQUESTS, 0)
  await apply({ profile: 'SCALE' }, 3)
  await assert.rejects(
    withTenant(db, smoke.north, async (tx) => {
      await changeQuota(tx, north, 'AI_REQUESTS', 1, 'rollback')
      throw new Error('отмена')
    }),
    /отмена/,
  )
  assert.equal((await profile()).usage.AI_REQUESTS, 0)
  assert.deepEqual((await Promise.all([consume('duplicate'), consume('duplicate')])).sort(), [false, true])
  await withTenant(db, smoke.south, async (tx) => {
    assert.equal(await hasFeature(tx, north, 'GOALS'), false)
    assert.deepEqual(
      await tx.selectFrom('usage_entries').selectAll().where('resource', '=', 'AI_REQUESTS').execute(),
      [],
    )
    assert.ok(await changeQuota(tx, { tenant_id: smoke.south }, 'AI_REQUESTS', 2, same))
  })
  await assert.rejects(
    withTenant(db, smoke.south, (tx) => changeQuota(tx, north, 'AI_REQUESTS', 1, 'forbidden')),
    { code: '42501' },
  )
  await assert.rejects(
    asMember(db, north, (tx, ctx) => updateFeatures(tx, ctx, { profile: 'CUSTOM' }, 4)),
    { code: 'VALIDATION_ERROR' },
  )
  assert.equal((await profile()).usage.AI_REQUESTS, 1)
})

test('X3-02 AC-X3-01: последнее место фонового задания доступно одной команде, отмена и завершение освобождают место', async (t) => {
  const { anna, db, apply, profile } = await setup(t)
  const scheme = project + '/permission-scheme'
  const { version, grants, bindings } = (await anna.send(scheme)).json()
  const allow = { subject: { user_id: smoke.anna }, action: 'data.export', effect: 'ALLOW' }
  assert.equal(
    (await anna.send(scheme, put({ bindings, grants: [...grants, allow] }, version))).statusCode,
    200,
  )
  await apply(custom({ JOBS: 1 }))
  const command = () => post({ format: 'CSV', jql: 'project = SHOP', columns: ['key', 'summary'] })
  const requests = [command(), command()]
  const responses = await Promise.all(requests.map((r) => anna.send('/exports', r)))
  const winner = responses.findIndex((r) => r.statusCode === 202)
  assert.ok(winner >= 0, responses.map((r) => r.body).join())
  const lost = responses[1 - winner]!
  assert.equal(lost.statusCode, 409, lost.body)
  assert.equal(lost.json().code, 'QUOTA_EXCEEDED')
  const job = responses[winner]!.json().job_id
  assert.equal((await anna.send('/exports', requests[winner])).json().job_id, job)
  assert.equal((await profile()).usage.JOBS, 1)
  assert.equal((await anna.send('/jobs/' + job + '/cancel', post({}, 1))).statusCode, 200)
  assert.equal((await profile()).usage.JOBS, 0)
  assert.equal((await anna.send('/exports', requests[1 - winner])).statusCode, 202)
  await runJobBatch(db, { tenantId: smoke.north, steps: 5 })
  assert.equal((await profile()).usage.JOBS, 0)
})

test('X3-02: место хранения резервируется до загрузки, снимается при отказе и учитывает общие объекты один раз', async (t) => {
  const { db, anna, profile, apply, issue } = await setup(t)
  const first = await issue(),
    second = await issue()
  const path = '/issues/' + first + '/attachments'
  const reserve = () =>
    anna.send(
      path,
      post({ filename: 'Предложение.txt', size_bytes: 20, media_type: 'text/plain', sha256: 'f'.repeat(64) }),
    )
  await apply(custom({ STORAGE_BYTES: 20 }))
  const one = await reserve()
  assert.equal(one.statusCode, 201, one.body)
  assert.equal((await reserve()).json().code, 'QUOTA_EXCEEDED')
  assert.equal((await profile()).usage.STORAGE_BYTES, 20)
  const id = one.json().id
  await withTenant(db, smoke.north, async (tx) => {
    await sql`INSERT INTO public.attachments(tenant_id,issue_id,uploader_id,kind,filename,size_bytes,media_type,object_key,state)
      SELECT tenant_id,${second}::uuid,uploader_id,kind,filename,size_bytes,media_type,object_key,state FROM public.attachments WHERE id=${id}::uuid`.execute(
      tx,
    )
    await tx.updateTable('attachments').set({ deleted_at: new Date() }).where('id', '=', id).execute()
  })
  assert.equal((await profile()).usage.STORAGE_BYTES, 20)
  await withTenant(db, smoke.north, (tx) =>
    tx
      .updateTable('attachments')
      .set({ state: 'REJECTED', reason: 'EXPIRED' })
      .where('issue_id', '=', second)
      .execute(),
  )
  assert.equal((await profile()).usage.STORAGE_BYTES, 0)
  assert.equal((await reserve()).statusCode, 201)
  await apply({ ...custom({}), modules: [] }, 2)
  assert.equal((await anna.send(path)).statusCode, 403)
  assert.equal((await anna.send('/attachments/' + id + '/content')).statusCode, 403)
})

test('X3-02: блокировка пользователя уменьшает занятость, снижение лимита не удаляет членства и отключённые отправки ждут', async (t) => {
  const { db, anna, profile, apply } = await setup(t)
  await apply({ ...custom({ ACTIVE_USERS: 3 }), modules: [] })
  const member = '/members/d1000000-0000-4000-8000-000000000003'
  assert.equal((await anna.send(member, patch({ state: 'DISABLED' }))).statusCode, 200)
  assert.equal((await profile()).usage.ACTIVE_USERS, 3)
  const denied = await anna.send(member, patch({ state: 'ACTIVE' }, 2))
  assert.equal(denied.statusCode, 409, denied.body)
  assert.equal(denied.json().code, 'QUOTA_EXCEEDED')
  await withTenant(db, smoke.north, async (tx) => {
    await tx.updateTable('users').set({ state: 'DISABLED' }).where('id', '=', smoke.elena).execute()
    const { id } = await tx
      .insertInto('outbox_events')
      .values({
        tenant_id: smoke.north,
        aggregate_type: 'test',
        aggregate_id: randomUUID(),
        aggregate_version: 1,
        event_type: 'test.event',
        correlation_id: randomUUID(),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await tx
      .insertInto('deliveries')
      .values(
        ['sheet-write', 'notice-email'].map((consumer) => ({
          tenant_id: smoke.north,
          event_id: id,
          consumer,
        })),
      )
      .execute()
  })
  assert.equal((await profile()).usage.ACTIVE_USERS, 2)
  assert.equal((await anna.send(member, patch({ state: 'ACTIVE' }, 2))).statusCode, 200)
  const sent: string[] = []
  const run = () =>
    drainOnce(db, {
      tenantId: smoke.north,
      maxPerTenant: 100,
      handlers: Object.fromEntries(
        ['sheet-write', 'notice-email'].map((key) => [
          key,
          {
            kind: 'external',
            deduplicates: true,
            run: async () => {
              sent.push(key)
            },
          },
        ]),
      ),
    })
  await run()
  assert.deepEqual(sent, [])
  await apply({ profile: 'SCALE' }, 2)
  await run()
  assert.deepEqual(sent.sort(), ['notice-email', 'sheet-write'])
  assert.equal((await profile()).usage.ACTIVE_USERS, 3)
})

test('X3-02 Q1-07: переход с 049 пересчитывает начальное потребление без повторного списания', async (t) => {
  const env = await temporaryDatabase(false)
  t.after(env.close)
  await installThrough(env, '049_analytics.sql')
  await seedSmoke(env.db, env.config, randomUUID())
  await seedIssues(env.db, env.config)
  await withTenant(env.db, smoke.north, (tx) =>
    sql`insert into public.jobs(tenant_id,author_id,access_revision,correlation_id,kind,parameters)
    values(${smoke.north}::uuid,${smoke.anna}::uuid,1,gen_random_uuid(),'EXPORT','{}')`.execute(tx),
  )
  assert.equal((await env.upgrade())[0], '050_features.sql')
  assert.deepEqual(await env.upgrade(), [])
  const profile = await asMember(env.db, north, profileSettings)
  assert.deepEqual(profile.usage, { ACTIVE_USERS: 4, JOBS: 1, AI_REQUESTS: 0, STORAGE_BYTES: 0 })
})

test('X3-02 P5-03 X1-02: отключение интеграций останавливает зависимые правила и отчёт поставки при включённых отчётах и автоматизации', async (t) => {
  const { anna, db, apply, issue } = await setup(t)
  const today = new Date().toISOString().slice(0, 10)
  const query = post({
    report: 'DELIVERY',
    source_type: 'PROJECT',
    source_id: p.north,
    from: today,
    to: today,
    timezone: 'UTC',
    settings: { service: 'orders', environment: 'prod' },
  })
  const report = await anna.send('/reports/query', query)
  assert.equal(report.statusCode, 200, report.body)
  const items = '/reports/runs/' + report.json().run_id + '/items?segment=DONE'
  assert.equal((await anna.send(items)).statusCode, 200)
  const issue_id = await issue()
  const draft = {
    scope: { kind: 'PROJECT', project_id: p.north },
    actor_id: smoke.anna,
    name: 'Приём заказа',
    trigger: { event: 'webhook.received' },
    nodes: [{ id: 'a', kind: 'comment', visibility: 'SHARED', body: 'Входящий заказ', next: null }],
  }
  const created = await anna.send('/rules', post(draft))
  assert.equal(created.statusCode, 201, created.body)
  const path = '/rules/' + created.json().id
  assert.equal((await anna.send(path + '/publish', post({}, 1))).statusCode, 200)
  await withTenant(db, smoke.north, (tx) =>
    emitEvent(tx, {
      tenant_id: smoke.north,
      actor_id: smoke.anna,
      aggregate_type: 'connection',
      aggregate_id: randomUUID(),
      aggregate_version: 1,
      event_type: 'hook.received',
      correlation_id: randomUUID(),
      payload: { project_id: p.north, issue_id },
    }),
  )
  const profile = await apply({ ...custom({}), modules: moduleCodes.filter((m) => m !== 'INTEGRATIONS') })
  for (const [url, options] of [
    ['/reports/query', query],
    [items, undefined],
    ['/rules', post(draft)],
    ['/rules', post({ ...draft, trigger: { event: 'delivery.received' } })],
    [
      '/rules',
      post({
        ...draft,
        trigger: { event: 'manual' },
        nodes: [{ id: 'a', kind: 'http', connection_id: randomUUID(), body: 'Заказ', next: null }],
      }),
    ],
    [path + '/simulate', post({ issue_id })],
  ] as const) {
    const res = await anna.send(url, options)
    assert.equal(res.statusCode, 403, url + ' ' + res.body)
    assert.equal(res.json().code, 'FEATURE_DISABLED')
  }
  assert.equal(
    (
      await anna.send(
        '/reports/query',
        post({ ...(query.body as object), report: 'QUEUE', settings: undefined }),
      )
    ).statusCode,
    200,
  )
  assert.equal(await processRules(db), 0)
  assert.equal((await anna.send(path + '/runs')).json().data[0].state, 'QUEUED')
  await apply({ profile: 'SCALE' }, profile.version)
  await processRules(db)
  assert.equal((await anna.send(path + '/runs')).json().data[0].state, 'SUCCEEDED')
  assert.equal((await anna.send('/reports/query', post(query.body))).statusCode, 200)
})
