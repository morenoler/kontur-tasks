import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHmac } from 'node:crypto'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import {
  blockersManifest,
  blockerReportManifest,
  type Extension,
  type Webhook,
  type HookDelivery,
  type Connection,
} from '../../packages/contracts/src/integrations.js'
import { asMember } from '../../packages/domain/src/context.js'
import { delegatedAccess } from '../../packages/domain/src/integrations.js'
import { enqueueHttpAction, httpActionStatus } from '../../packages/domain/src/integration-actions.js'
import { resolveDelivery } from '../../packages/domain/src/events.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import { integrationHandlers } from '../../apps/worker/src/integrations.js'
import {
  integrationVault,
  signWebhook,
  type HookMessage,
  type HookTransport,
} from '../../packages/adapters/src/integration-security.js'

const project = smokeProjects.north
const path = '/api/v1/tenants/' + smoke.north
const subject = (user_id: string = smoke.anna) => ({
  tenant_id: smoke.north,
  user_id,
  trace_id: randomUUID(),
})
const receiver = 'https://hooks.example.org/notify?channel=sale'
const service = {
  name: 'Контроль выпуска',
  provider: 'WEBHOOK',
  external_account: 'demo',
  scopes: ['read', 'send', 'write'],
  endpoint: receiver,
  project_ids: [project],
}
const issuePath = '/projects/' + project + '/issues'
const expires = () => new Date(Date.now() + 60 * 60 * 1000).toISOString()
const bug = (summary: string) => ({ type_id: smokeProjects.bug, summary })
async function fixture(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  f.config.INTEGRATION_ALLOWED_HOSTS = 'hooks.example.org'
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const asAnna = <T>(fn: Parameters<typeof asMember<T>>[2]) => asMember(f.db, subject(), fn)
  const other = async () => {
    const response = await anna.send('/projects', {
      method: 'POST',
      body: { name: 'Кадры', key: 'HR', kind: 'BUSINESS', template: 'STANDARD' },
    })
    assert.equal(response.statusCode, 201)
    return response.json<ProjectDetail>()
  }
  const connection = async (changes: Record<string, unknown> = {}) => {
    const result = await anna.send('/connections', { method: 'POST', body: { ...service, ...changes } })
    assert.equal(result.statusCode, 201, result.statusCode === 201 ? '' : result.body)
    return result.json<Connection & { signing_secret: string }>()
  }
  const issue = async (summary: string, hr?: ProjectDetail) => {
    const response = await anna.send('/projects/' + (hr?.id ?? project) + '/issues', {
      method: 'POST',
      body: { type_id: hr ? hr.types[0]!.id : smokeProjects.bug, summary },
    })
    assert.equal(response.statusCode, 201, response.body)
    return response.json<IssueDetail>()
  }
  const work = (transport: HookTransport) =>
    drainOnce(f.db, {
      tenantId: smoke.north,
      maxPerTenant: 100,
      handlers: integrationHandlers(f.db, f.config, transport),
    })
  return { ...f, anna, ivan, asAnna, connection, issue, other, work }
}

test('X2-01 X2-06: PAT storage, replay, expiry, scope, tenant, mutation and revocation', async (t) => {
  const { anna, ivan, server, db, asAnna } = await fixture(t)
  const create = {
    method: 'POST' as const,
    key: randomUUID(),
    body: { name: 'Импорт', scopes: ['read'], expires_at: expires() },
  }
  const issue = await ivan.send('/tokens', create)
  assert.equal(issue.statusCode, 201)
  const { token, id, ...meta } = issue.json()
  assert.ok(token && id)
  const replay = await ivan.send('/tokens', create)
  assert.deepEqual(replay.json(), { id, ...meta })
  assert.equal((await anna.send('/tokens')).json().data.length, 0)
  const issued = (await ivan.send('/tokens')).json()
  assert.deepEqual(issued.data, [{ id, ...meta }])
  assert.equal((await anna.send('/tokens/' + id, { method: 'DELETE', version: 1 })).statusCode, 404)
  const read = (target = path + '/projects', auth = token) =>
    server.inject({ url: target, headers: { authorization: 'Bearer ' + auth } })
  assert.equal((await read()).statusCode, 200)
  assert.equal((await read(path + '/tokens')).statusCode, 403)
  assert.equal((await read('/api/v1/tenants/' + smoke.south + '/projects')).statusCode, 401)
  assert.equal((await read(path + '/projects', 'wrong-token')).statusCode, 401)
  assert.equal(
    (await ivan.send('/projects', { headers: { authorization: 'Bearer ' + token } })).statusCode,
    403,
  )
  const write = (auth: string, key = randomUUID()) =>
    server.inject({
      method: 'POST',
      url: path + issuePath,
      headers: { authorization: 'Bearer ' + auth, 'idempotency-key': key },
      payload: bug('Сервисный отчёт'),
    })
  assert.equal((await write(token)).statusCode, 403)
  const writable = (
    await ivan.send('/tokens', { ...create, key: randomUUID(), body: { ...create.body, scopes: ['write'] } })
  ).json()
  assert.equal((await read(path + '/projects', writable.token)).statusCode, 403)
  const key = randomUUID()
  const ok = await write(writable.token, key)
  assert.equal(ok.statusCode, 201, ok.body)
  assert.deepEqual((await write(writable.token, key)).json(), ok.json())
  const page = await ivan.send('/tokens?limit=1')
  assert.ok(page.json().next_cursor)
  assert.equal((await ivan.send('/tokens?limit=1&cursor=' + page.json().next_cursor)).json().data.length, 1)
  assert.equal(
    (
      await ivan.send('/tokens', {
        ...create,
        key: randomUUID(),
        body: { ...create.body, expires_at: '2000-01-01T00:00:00Z' },
      })
    ).statusCode,
    422,
  )
  await withTenant(db, smoke.north, async (tx) => {
    const rows = await tx
      .selectFrom('idempotency_records')
      .select('response_body')
      .where('path', '=', path + '/tokens')
      .execute()
    assert.equal(rows.length, 2)
    assert.equal(JSON.stringify(rows).includes(token), false)
    assert.equal(JSON.stringify(rows).includes(writable.token), false)
  })
  await asAnna(async (tx) => {
    await tx
      .updateTable('personal_tokens')
      .set({ created_at: new Date(Date.now() - 10000), expires_at: new Date(Date.now() - 5000) })
      .where('id', '=', writable.id)
      .execute()
  })
  assert.equal((await write(writable.token, key)).statusCode, 401)
  assert.equal((await ivan.send('/tokens/' + id, { method: 'DELETE', version: 3 })).statusCode, 412)
  assert.equal((await ivan.send('/tokens/' + id, { method: 'DELETE', version: 1 })).statusCode, 204)
  assert.equal((await read()).statusCode, 401)
})

test('X2-01 X2-06: service credentials only once, delegated scopes and project ids checked on every use', async (t) => {
  const { anna, ivan, config, connection, asAnna, db, other } = await fixture(t)
  const input = {
    method: 'POST' as const,
    body: { ...service, access_token: randomUUID(), reader_ids: [smoke.ivan] },
    key: randomUUID(),
  }
  assert.equal((await ivan.send('/connections', input)).statusCode, 403)
  assert.equal(
    (
      await anna.send('/connections', {
        ...input,
        body: { ...input.body, endpoint: 'https://disallowed.example.org' },
      })
    ).statusCode,
    422,
  )
  assert.equal(
    (
      await anna.send('/connections', {
        ...input,
        body: { ...input.body, project_ids: [smokeProjects.south] },
      })
    ).statusCode,
    404,
  )
  const ok = await anna.send('/connections', input)
  assert.equal(ok.statusCode, 201)
  const { signing_secret, ...record } = ok.json()
  assert.equal(record.endpoint, 'https://hooks.example.org')
  assert.ok(signing_secret)
  assert.deepEqual((await anna.send('/connections', input)).json(), record)
  assert.deepEqual((await anna.send('/connections')).json().data, [record])
  const health = '/connections/' + record.id + '/health'
  assert.deepEqual((await anna.send(health)).json(), record)
  assert.equal((await ivan.send(health)).statusCode, 403)
  await asAnna(async (tx) => {
    for (const rows of [
      await tx.selectFrom('connection_secrets').selectAll().execute(),
      await tx.selectFrom('audit_log').selectAll().execute(),
      await tx.selectFrom('idempotency_records').selectAll().execute(),
      await tx.selectFrom('connections').selectAll().execute(),
    ]) {
      const text = JSON.stringify(rows)
      assert.ok(
        !text.includes(signing_secret) &&
          !text.includes(input.body.access_token) &&
          !text.includes('channel=sale'),
      )
    }
  })
  const vault = integrationVault(config)
  const auth = { provider: 'SHEETS', scopes: ['write'], access_token: randomUUID(), endpoint: undefined }
  const grant = await connection(auth)
  const get = (id: string, ids: string[] = [project]) =>
    asAnna((tx, ctx) => delegatedAccess(tx, ctx, vault, id, 'SHEETS', ids))
  assert.deepEqual(await get(grant.id), {
    access_token: auth.access_token,
    external_account: service.external_account,
  })
  await assert.rejects(get(grant.id, [(await other()).id]), /NOT_FOUND/)
  await assert.rejects(get(record.id), /NOT_FOUND/)
  await assert.rejects(get((await connection({ ...auth, access_token: undefined })).id), /FORBIDDEN/)
  await assert.rejects(get((await connection({ ...auth, scopes: ['read'] })).id), /FORBIDDEN/)
  await assert.rejects(
    asMember(db, subject(smoke.ivan), (tx, ctx) =>
      delegatedAccess(tx, ctx, vault, grant.id, 'SHEETS', [project]),
    ),
    /NOT_FOUND/,
  )
  assert.equal(
    (await anna.send('/connections/' + grant.id, { method: 'DELETE', version: grant.version })).statusCode,
    204,
  )
  assert.equal((await anna.send('/connections/' + grant.id + '/health')).json().state, 'REVOKED')
  await assert.rejects(get(grant.id), /NOT_FOUND/)
})

test('X2-02 X2-03 X2-06 AC-X2-01 AC-X2-02: verify exact bytes before parsing, prevent inbound duplicates and cross-project events', async (t) => {
  const { anna, server, connection, asAnna, issue, other } = await fixture(t)
  const conn = await connection()
  const shared = await issue('Оплата заказа'),
    hr = await other(),
    secret = await issue('Итоги собеседования', hr)
  const post = (
    body: string,
    key = conn.signing_secret,
    stamp = Math.floor(Date.now() / 1000),
    target = conn.id,
  ) =>
    server.inject({
      method: 'POST',
      url: '/api/v1/hooks/' + target,
      headers: {
        'content-type': 'application/json',
        'x-timestamp': String(stamp),
        'x-signature': signWebhook(key, Buffer.from(body), stamp),
      },
      payload: body,
    })
  const data = {
    event_id: 'sale-42',
    project_id: project,
    issue_id: shared.id,
    data: { action: 'завершено' },
  }
  const raw = JSON.stringify(data, null, 2) + '\n'
  assert.equal((await post('not json', 'wrong')).statusCode, 401)
  assert.equal((await post(raw, 'wrong')).statusCode, 401)
  assert.equal((await post(raw, conn.signing_secret, 1)).statusCode, 401)
  assert.equal((await post('not json')).statusCode, 400)
  assert.equal((await post('[]')).statusCode, 422)
  assert.equal((await post(' '.repeat(1024 * 1024 + 1))).statusCode, 413)
  assert.equal((await post(JSON.stringify({ ...data, tenant_id: smoke.south }))).statusCode, 422)
  assert.equal(
    (await post(JSON.stringify({ ...data, project_id: hr.id, issue_id: secret.id }))).statusCode,
    404,
  )
  assert.equal((await post(JSON.stringify({ ...data, issue_id: secret.id }))).statusCode, 404)
  const count = () =>
    asAnna(async (tx) => ({
      incoming: (await tx.selectFrom('inbound_events').select('id').execute()).length,
      queued: (
        await tx.selectFrom('outbox_events').select('id').where('event_type', '=', 'hook.received').execute()
      ).length,
    }))
  assert.deepEqual(await count(), { incoming: 0, queued: 0 })
  const [one, two] = await Promise.all([post(raw), post(raw)])
  assert.equal(one.statusCode, 202, one.body)
  assert.equal(two.statusCode, 202, two.body)
  assert.deepEqual(one.json(), two.json())
  assert.equal((await post(JSON.stringify({ ...data, data: { action: 'изменено' } }))).statusCode, 409)
  assert.deepEqual(await count(), { incoming: 1, queued: 1 })
  assert.ok((await anna.send('/connections/' + conn.id + '/health')).json().last_sync_at)
  assert.equal((await anna.send('/connections/' + conn.id, { method: 'DELETE', version: 1 })).statusCode, 204)
  assert.equal((await post(raw)).statusCode, 404)
})

test('X2-02 X2-06 AC-X2-01: webhook signed attempts 503,503,204 use the same id, suppress filtered and later deliveries', async (t) => {
  const { anna, ivan, issue, connection, work, asAnna } = await fixture(t)
  const service = await connection()
  const filter = await anna.send('/filters', {
    method: 'POST',
    body: { name: 'Продажи', jql: 'summary ~ "Оплата"', columns: ['summary'] },
  })
  assert.equal(filter.statusCode, 201, filter.body)
  const hookInput = {
    connection_id: service.id,
    events: ['issue.created', 'comment.created'],
    message_version: 1,
    filter_id: filter.json().id,
  }
  const created = await anna.send('/webhooks', { method: 'POST', body: hookInput })
  assert.equal(created.statusCode, 201, created.body)
  const sub = created.json()
  assert.deepEqual((await anna.send('/webhooks')).json().data, [sub])
  const endpoint = '/webhooks/' + sub.id
  const history = async () =>
    (await anna.send(endpoint + '/deliveries')).json<{ data: HookDelivery[] }>().data
  assert.equal((await ivan.send(endpoint + '/deliveries')).statusCode, 403)
  await issue('Другой вопрос')
  const target = await issue('Оплата заказа')
  const messages: HookMessage[] = []
  const fake: HookTransport = async (msg) => {
    messages.push(msg)
    return { status: messages.length < 3 ? 503 : 204 }
  }
  for (let i = 1; i <= 3; i++) {
    await work(fake)
    assert.equal(messages.length, i)
    const row = (await history())[0]!
    assert.equal(row.state, i === 3 ? 'SUCCEEDED' : 'PENDING')
    assert.equal(row.attempt, i)
    assert.equal(row.attempts.length, i)
    const { body, headers, url } = messages[i - 1]!
    assert.equal(url.href, receiver)
    assert.equal(headers['X-Delivery-Id'], row.id)
    assert.equal(
      headers['X-Signature'],
      signWebhook(service.signing_secret, body, Number(headers['X-Timestamp'])),
    )
    assert.equal(JSON.parse(body.toString()).issue_id, target.id)
    assert.equal(JSON.parse(body.toString()).event, 'issue.created')
    assert.equal(body.toString().includes('Оплата'), false)
    if (i < 3)
      await asAnna((tx) =>
        tx
          .updateTable('deliveries')
          .set({ next_at: new Date(0) })
          .where('id', '=', row.id)
          .execute(),
      )
  }
  assert.equal(new Set(messages.map((m) => m.headers['X-Delivery-Id'])).size, 1)
  assert.deepEqual(
    (await history())[0]!.attempts.map((row) => row.status),
    [503, 503, 204],
  )
  await work(fake)
  assert.equal(messages.length, 3)
  assert.equal(
    (
      await anna.send('/issues/' + target.id + '/comments', {
        method: 'POST',
        body: { body: 'Текст не передаётся наружу', visibility: 'SHARED' },
      })
    ).statusCode,
    201,
  )
  await work(fake)
  assert.equal(messages.length, 4)
  assert.equal(messages[3]!.body.toString().includes('Текст'), false)
  assert.equal((await anna.send(endpoint, { method: 'DELETE', version: 1 })).statusCode, 204)
  await issue('Оплата картой')
  await work(fake)
  assert.equal(messages.length, 4)
})

test('X2-02 X1-04 X1-05: HTTP rule command retries only after failure or manual reconciliation, revocation blocks pending work', async (t) => {
  const { anna, db, asAnna, work, connection, issue } = await fixture(t)
  const service = await connection()
  const target = await issue('Заказать оплату')
  const action = {
    connection_id: service.id,
    project_id: project,
    issue_id: target.id,
    body: { name: target.key },
    action_id: randomUUID(),
  }
  const submit = (input = action) => asAnna((tx, actor) => enqueueHttpAction(tx, actor, input))
  const status = (id: string) => asAnna((tx, actor) => httpActionStatus(tx, actor, id))
  const result = await submit()
  assert.deepEqual(await submit(), result)
  await assert.rejects(submit({ ...action, body: { name: 'new' } }), /KEY_REUSED/)
  await assert.rejects(
    submit({ ...action, body: { name: 'x'.repeat(1024 * 1024 + 1) }, action_id: randomUUID() }),
    /PAYLOAD_TOO_LARGE/,
  )
  await assert.rejects(status(randomUUID()), /NOT_FOUND/)
  await work(async () => ({ status: 302 }))
  assert.equal((await status(result.delivery_id)).state, 'FAILED')
  assert.deepEqual(await submit(), result)
  await work(async () => {
    throw new Error('timeout after sending')
  })
  assert.equal((await status(result.delivery_id)).state, 'UNKNOWN')
  assert.deepEqual(await submit(), result)
  assert.equal((await status(result.delivery_id)).state, 'UNKNOWN')
  await resolveDelivery(db, subject(), result.delivery_id, 'confirmed-not-delivered')
  await work(async () => ({ status: 200 }))
  assert.equal((await status(result.delivery_id)).state, 'SUCCEEDED')
  assert.deepEqual(await submit(), result)
  const blocked = await submit({ ...action, action_id: randomUUID() })
  assert.equal(
    (await anna.send('/connections/' + service.id, { method: 'DELETE', version: service.version }))
      .statusCode,
    204,
  )
  let calls = 0
  await work(async () => {
    calls++
    return { status: 200 }
  })
  assert.equal(calls, 0)
  assert.equal((await status(blocked.delivery_id)).state, 'FAILED')
  await assert.rejects(submit(), /NOT_FOUND/)
})

test('X2-05 AC-X2-02: only approved installed panel receives a permission-checked count that vanishes after revoke', async (t) => {
  const { anna, ivan, other, issue } = await fixture(t)
  const pay = await issue('Оплата')
  const publicBlocker = await issue('Проверка')
  const privateBlocker = await issue('Закрытый вопрос', await other())
  for (const source of [publicBlocker, privateBlocker]) {
    const res = await anna.send('/issues/' + source.id + '/links', {
      method: 'POST',
      version: source.version,
      body: { kind: 'BLOCKS', target_id: pay.id },
    })
    assert.equal(res.statusCode, 201, res.body)
  }
  const request = { method: 'POST' as const, body: { manifest: blockersManifest, confirmed: true } }
  const panel = '/issues/' + pay.id + '/extensions'
  assert.deepEqual((await ivan.send(panel)).json().data, [])
  assert.equal((await ivan.send('/extensions', request)).statusCode, 403)
  assert.equal(
    (
      await anna.send('/extensions', {
        method: 'POST',
        body: { manifest: blockersManifest, confirmed: false },
      })
    ).statusCode,
    422,
  )
  assert.equal(
    (
      await anna.send('/extensions', {
        method: 'POST',
        body: { manifest: { ...blockersManifest, scopes: ['issues.write'] }, confirmed: true },
      })
    ).statusCode,
    422,
  )
  const installed = await anna.send('/extensions', request)
  assert.equal(installed.statusCode, 201, installed.body)
  const row = installed.json()
  assert.deepEqual((await anna.send('/extensions')).json().data, [row])
  assert.equal((await anna.send('/extensions', request)).statusCode, 409)
  assert.equal((await anna.send(panel)).json().data[0].blockers, 2)
  const visible = (await ivan.send(panel)).json()
  assert.deepEqual(visible.data, [{ id: row.id, manifest_id: 'demo.blockers', blockers: 1 }])
  assert.equal((await ivan.send('/issues/' + privateBlocker.id + '/extensions')).statusCode, 404)
  assert.equal(
    (await anna.send('/extensions/' + row.id, { method: 'DELETE', version: row.version })).statusCode,
    204,
  )
  assert.deepEqual((await ivan.send(panel)).json().data, [])
  assert.equal((await ivan.send('/issues/' + pay.id)).statusCode, 200)
})

test('X2-03 X2-04 X2-05 AC-X2-02: SHOP credentials cannot read HR, removed chat access, extension command, hook, token and panel stop independently', async (t) => {
  const { anna, ivan, db, config, server, issue, other, connection, work } = await fixture(t)
  const primary = await issue('Проверить оплату')
  const blocker = await issue('Доступные данные')
  const hidden = await issue('Закрытые сведения', await other())
  for (const source of [blocker, hidden]) {
    const result = await anna.send('/issues/' + source.id + '/links', {
      method: 'POST',
      version: source.version,
      body: { kind: 'BLOCKS', target_id: primary.id },
    })
    assert.equal(result.statusCode, 201)
  }
  const target = await connection()
  const install = (manifest = blockerReportManifest, connection_id: string | undefined = target.id) => ({
    method: 'POST' as const,
    body: { manifest, connection_id, confirmed: true },
  })
  assert.equal(
    (
      await anna.send('/extensions', {
        method: 'POST',
        body: { manifest: blockerReportManifest, confirmed: true },
      })
    ).statusCode,
    422,
  )
  assert.equal((await anna.send('/extensions', install(blockersManifest))).statusCode, 422)
  const ordinary = await anna.send('/extensions', {
    method: 'POST',
    body: { manifest: blockersManifest, confirmed: true },
  })
  const report = await anna.send('/extensions', install())
  assert.equal(report.statusCode, 201, report.body)
  const extension = report.json<Extension>()
  assert.equal(extension.connection_id, target.id)
  const panel = '/issues/' + primary.id + '/extensions',
    endpoint = panel + '/' + extension.id + '/blockers'
  const visible = (await anna.send(panel + '?limit=1')).json()
  assert.ok(visible.next_cursor)
  const next = (await anna.send(panel + '?limit=1&cursor=' + visible.next_cursor)).json()
  assert.equal(next.has_more, false)
  assert.notEqual(visible.data[0].id, next.data[0].id)
  const entries = [...visible.data, ...next.data]
  assert.equal(entries.find((row) => row.id === extension.id).blockers, 1)
  assert.equal(entries.find((row) => row.id === ordinary.json().id).blockers, 2)
  assert.equal((await ivan.send(endpoint)).statusCode, 404)
  const keyBody = {
    name: 'Команда проверки',
    scopes: ['read'],
    extension_id: extension.id,
    expires_at: expires(),
  }
  const create = { method: 'POST' as const, key: randomUUID(), body: keyBody }
  assert.equal((await ivan.send('/tokens', create)).statusCode, 403)
  assert.equal(
    (await anna.send('/tokens', { method: 'POST', body: { ...keyBody, scopes: ['write'] } })).statusCode,
    403,
  )
  assert.equal(
    (await anna.send('/tokens', { method: 'POST', body: { ...keyBody, extension_id: ordinary.json().id } }))
      .statusCode,
    404,
  )
  const issued = await anna.send('/tokens', create)
  assert.equal(issued.statusCode, 201)
  const token = issued.json().token as string
  assert.ok(token)
  assert.equal((await anna.send('/tokens', create)).json().token, undefined)
  const invoke = (url = endpoint) =>
    server.inject({ url: path + url, headers: { authorization: 'Bearer ' + token } })
  const result = await invoke()
  assert.equal(result.statusCode, 200, result.body)
  assert.deepEqual(result.json().data, [{ id: blocker.id, key: blocker.key, summary: blocker.summary }])
  assert.ok(!result.body.includes(hidden.summary))
  assert.equal(
    (await invoke('/issues/' + hidden.id + '/extensions/' + extension.id + '/blockers')).statusCode,
    404,
  )
  assert.equal((await invoke('/projects')).statusCode, 403)

  const slack = await connection({
    provider: 'SLACK',
    scopes: ['read', 'write'],
    endpoint: undefined,
    external_account: 'T1',
  })
  const actors = '/connections/' + slack.id + '/mappings'
  const mapping = await anna.send(actors, {
    method: 'POST',
    body: { external_id: 'U1', user_id: smoke.anna, source_revision: 1 },
  })
  assert.equal(mapping.statusCode, 201)
  const event = (item: IssueDetail) => ({
    action: 'TRANSITION',
    external_user: 'U1',
    event_id: randomUUID(),
    project_id: project,
    issue_id: item.id,
    issue_version: item.version,
    transition: { transition_id: randomUUID(), fields: {} },
  })
  const send = (value: unknown) => {
    const raw = JSON.stringify(value),
      stamp = String(Math.floor(Date.now() / 1000))
    const signature = createHmac('sha256', slack.signing_secret)
      .update('v0:' + stamp + ':' + raw)
      .digest('hex')
    return server.inject({
      method: 'POST',
      url: '/api/v1/hooks/' + slack.id,
      headers: {
        'content-type': 'application/json',
        'x-slack-request-timestamp': stamp,
        'x-slack-signature': 'v0=' + signature,
      },
      payload: raw,
    })
  }
  assert.equal((await send(event(hidden))).statusCode, 404)
  assert.equal(
    (await anna.send(actors + '/' + mapping.json().id, { method: 'DELETE', version: 1 })).statusCode,
    204,
  )
  const snapshot = (await anna.send('/issues/' + primary.id)).json<IssueDetail>()
  assert.equal((await send(event(snapshot))).statusCode, 403)
  assert.equal((await anna.send('/issues/' + primary.id)).json().version, snapshot.version)

  const delivery = (await anna.send('/webhooks'))
    .json<{ data: Webhook[] }>()
    .data.find((item) => item.extension_id === extension.id)!
  assert.ok(delivery.active)
  const received: HookMessage[] = []
  const relay: HookTransport = async (value) => {
    received.push(value)
    return { status: 204 }
  }
  const actual = await issue('Событие расширения')
  await work(relay)
  await work(relay)
  assert.equal(received.length, 1)
  assert.equal(JSON.parse(received[0]!.body.toString()).issue_id, actual.id)
  await issue('Отложенная отправка')
  const expand = integrationHandlers(db, config, relay)['webhook-expand']!
  await drainOnce(db, { tenantId: smoke.north, maxPerTenant: 100, handlers: { 'webhook-expand': expand } })
  const states = async () =>
    (await anna.send('/webhooks/' + delivery.id + '/deliveries'))
      .json<{ data: HookDelivery[] }>()
      .data.map((row) => row.state)
      .sort()
  assert.deepEqual(await states(), ['PENDING', 'SUCCEEDED'])
  const unlink = async (id: string) => anna.send('/extensions/' + id, { method: 'DELETE', version: 1 })
  assert.equal((await unlink(extension.id)).statusCode, 204)
  assert.equal((await invoke()).statusCode, 401)
  assert.deepEqual(await states(), ['FAILED', 'SUCCEEDED'])
  assert.equal((await anna.send(endpoint)).statusCode, 404)
  assert.ok((await anna.send('/tokens')).json().data[0].revoked_at)
  assert.equal((await anna.send('/webhooks')).json().data[0].active, false)
  assert.equal((await unlink(ordinary.json().id)).statusCode, 204)
  await issue('Событие после отзыва')
  await work(relay)
  await work(relay)
  assert.equal(received.length, 1)
  assert.deepEqual((await ivan.send(panel)).json().data, [])
  assert.equal((await ivan.send('/issues/' + primary.id)).statusCode, 200)
  assert.equal((await ivan.send('/issues/' + primary.id + '/history')).statusCode, 200)
})

test('X2-05: disconnecting a source or its subscription retires the dependent extension and keeps independent hooks', async (t) => {
  const { anna, ivan, issue, connection } = await fixture(t)
  const first = await connection({ reader_ids: [smoke.ivan] })
  const second = await connection()
  const task = await issue('Проверить полномочия')
  const ordinary = await anna.send('/webhooks', {
    method: 'POST',
    body: { connection_id: first.id, events: ['issue.created'], message_version: 1 },
  })
  assert.equal(ordinary.statusCode, 201)
  const register = async (id: string) => {
    const created = await anna.send('/extensions', {
      method: 'POST',
      body: { manifest: blockerReportManifest, confirmed: true, connection_id: id },
    })
    assert.equal(created.statusCode, 201, created.body)
    return created.json<Extension>()
  }
  const install = await register(first.id)
  const assigned = (await anna.send('/webhooks'))
    .json<{ data: Webhook[] }>()
    .data.find((row) => row.extension_id === install.id)!
  assert.equal(
    (await ivan.send('/issues/' + task.id + '/extensions/' + install.id + '/blockers')).statusCode,
    200,
  )
  assert.equal(
    (await anna.send('/webhooks/' + assigned.id, { method: 'DELETE', version: assigned.version })).statusCode,
    204,
  )
  assert.equal((await anna.send('/extensions')).json().data[0].active, false)
  const enabled = (await anna.send('/webhooks')).json<{ data: Webhook[] }>().data.filter((row) => row.active)
  assert.deepEqual(
    enabled.map((row) => row.id),
    [ordinary.json().id],
  )
  const active = await register(second.id)
  assert.equal(
    (await anna.send('/connections/' + second.id, { method: 'DELETE', version: 1 })).statusCode,
    204,
  )
  const state = (await anna.send('/extensions'))
    .json<{ data: Extension[] }>()
    .data.find((row) => row.id === active.id)!
  assert.equal(state.active, false)
  assert.deepEqual(state.grants, [])
})

test('Q1-01 X2-02 X2-03: connection pages report available destinations without disclosing host policy or credentials', async (t) => {
  const { anna, ivan, config, connection } = await fixture(t)
  const stage = async (suffix = '') => {
    const result = await anna.send('/connections' + suffix)
    assert.equal(result.statusCode, 200)
    return result.json<{
      data: Connection[]
      next_cursor: string | null
      capabilities: {
        secret_storage: boolean
        webhook_destinations: boolean
        webhook_connection_ids: string[]
      }
    }>()
  }
  const available = { secret_storage: true, webhook_destinations: true, webhook_connection_ids: [] }
  const empty = { secret_storage: false, webhook_destinations: false, webhook_connection_ids: [] }
  assert.deepEqual((await stage()).capabilities, available)
  assert.equal((await ivan.send('/connections')).statusCode, 403)
  const grant = await connection()
  const read = await connection({
    name: 'Repository',
    provider: 'GITHUB',
    external_account: 'acme/repo',
    scopes: ['read'],
    endpoint: undefined,
  })
  assert.deepEqual((await stage()).capabilities, { ...available, webhook_connection_ids: [grant.id] })
  const first = await stage('?limit=1')
  assert.ok(first.next_cursor)
  const next = await stage('?limit=1&cursor=' + encodeURIComponent(first.next_cursor))
  assert.equal(new Set([...first.data, ...next.data].map((row) => row.id)).size, 2)
  for (const page of [first, next]) {
    assert.deepEqual(page.capabilities.webhook_connection_ids, page.data[0]?.id === read.id ? [] : [grant.id])
  }
  const subscribe = () =>
    anna.send('/webhooks', {
      method: 'POST',
      body: { connection_id: grant.id, events: ['issue.created'], message_version: 1 },
    })
  const local = config.local
  const key = config.INTEGRATION_MASTER_KEY
  try {
    config.local = false
    config.INTEGRATION_MASTER_KEY = undefined
    assert.deepEqual((await stage()).capabilities, empty)
    assert.equal((await subscribe()).statusCode, 503)
    assert.equal(
      (await anna.send('/connections', { method: 'POST', body: { ...service, name: 'other' } })).statusCode,
      503,
    )
    assert.equal((await stage()).data.length, 2)
  } finally {
    config.local = local
    config.INTEGRATION_MASTER_KEY = key
  }
  config.INTEGRATION_ALLOWED_HOSTS = 'localhost, bad/target,files.internal,127.0.0.1, ,*.example.org'
  assert.deepEqual((await stage()).capabilities, { ...empty, secret_storage: true })
  config.INTEGRATION_ALLOWED_HOSTS = 'private-destination.example.org'
  const changed = await stage()
  assert.deepEqual(changed.capabilities, available)
  assert.ok(!JSON.stringify(changed).includes('private-destination.example.org'))
  assert.equal((await subscribe()).statusCode, 422)
  assert.deepEqual((await anna.send('/webhooks')).json().data, [])
  config.INTEGRATION_ALLOWED_HOSTS = ' HOOKS.EXAMPLE.ORG '
  assert.equal((await subscribe()).statusCode, 201)
  config.local = false
  config.INTEGRATION_MASTER_KEY = undefined
  try {
    assert.equal(
      (await anna.send('/connections/' + grant.id, { method: 'DELETE', version: grant.version })).statusCode,
      204,
    )
    assert.equal((await stage()).data.find((row) => row.id === grant.id)?.state, 'REVOKED')
  } finally {
    config.local = local
    config.INTEGRATION_MASTER_KEY = key
  }
  assert.deepEqual((await stage()).capabilities, available)
})
