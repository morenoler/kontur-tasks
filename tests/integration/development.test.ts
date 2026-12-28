import { drainOnce } from '../../apps/worker/src/delivery.js'
import { integrationHandlers } from '../../apps/worker/src/integrations.js'
import type { ProviderTransport } from '../../packages/adapters/src/provider-requests.js'
import { finish, start, members, complete, patch } from '../fixtures/sprints.js'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import type { ReleaseReadiness } from '../../packages/contracts/src/releases.js'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setup, post, project } from '../fixtures/sprints.js'
import { smoke } from '../fixtures/api.js'
import { smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { DevInput, DevObject, DeliveryMetrics } from '../../packages/contracts/src/development.js'

const origin = 'https://github.com/acme/shop/'
const at = (hours: number) => new Date(Date.parse('2027-02-02T00:00:00Z') + hours * 3600000).toISOString()
const setupDev = async (t: TestContext) => {
  const f = await setup(t)
  const connect = async (fields: Record<string, unknown> = {}) => {
    const result = await f.anna.send(
      '/connections',
      post({
        provider: 'GITHUB',
        name: 'Репозиторий',
        external_account: 'acme/shop',
        scopes: ['read', 'write'],
        project_ids: [smokeProjects.north],
        ...fields,
      }),
    )
    assert.equal(result.statusCode, 201)
    return result.json<{ id: string; signing_secret: string }>()
  }
  const repository = await connect()
  const endpoint = (id: string) => '/dev/connections/' + id + '/events'
  const input = (
    kind: DevInput['kind'],
    key: string,
    payload: Partial<DevInput['payload']> = {},
    revision = 1,
    hour = 0,
  ): DevInput => ({
    delivery_id: randomUUID(),
    kind,
    external_id: key,
    revision,
    occurred_at: at(hour),
    payload: { state: 'SUCCESS', url: origin + 'item/' + key, ...payload },
  })
  const send = async (event: DevInput, id = repository.id) => {
    const res = await f.anna.send(endpoint(id), post(event))
    assert.equal(res.statusCode, 202, res.body)
    return res.json()
  }
  const objects = (id: string) => '/issues/' + id + '/development'
  const metrics = async (from = '2027-02-01', to = '2027-02-15', environment = 'production') => {
    const result = await f.anna.send(
      project +
        '/delivery-metrics?from=' +
        from +
        '&to=' +
        to +
        '&environment=' +
        environment +
        '&service=checkout',
    )
    assert.equal(result.statusCode, 200, result.body)
    return result.json<DeliveryMetrics>()
  }
  return { ...f, repository, connect, endpoint, input, send, objects, metrics }
}

test('P4-04 X2-04 AC-P4-03: exact issue keys, aliases, late revision, replay, repository reader and revocation', async (t) => {
  const { anna, ivan, db, repository, add, input, send, endpoint, objects } = await setupDev(t)
  const issue = await add('Проверить выпуск')
  await withTenant(db, smoke.north, (tx) =>
    tx
      .insertInto('issue_keys')
      .values({ tenant_id: smoke.north, key: 'OLD-3', issue_id: issue.id, is_current: false })
      .execute(),
  )
  const event = input('PULL_REQUEST', 'pr-8', { title: 'Исправить OLD-3', state: 'OPEN' }, 8)
  const receipt = await send(event)
  assert.equal(receipt.state, 'APPLIED')
  assert.deepEqual(await send(event), receipt)
  assert.equal((await anna.send(endpoint(repository.id), post({ ...event, revision: 9 }))).statusCode, 409)
  assert.equal(
    (await send(input('PULL_REQUEST', 'pr-8', { state: 'MERGED', title: 'Закрыть ' + issue.key }, 7))).state,
    'IGNORED',
  )
  await send(input('BRANCH', 'branch', { branch: 'feature/' + issue.key + '-receipt' }))
  await send(input('FEATURE_FLAG', 'payments', { state: 'ENABLED', issue_keys: [issue.key] }))
  await send(input('COMMIT', 'bad', { message: 'A' + issue.key + ' ' + issue.key + 'Z' }))
  const data = (await anna.send(objects(issue.id))).json<{ data: DevObject[] }>().data
  assert.equal(data.length, 3)
  const pr = data.find((row) => row.kind === 'PULL_REQUEST')!
  assert.equal(pr.state, 'OPEN')
  assert.equal(pr.revision, 8)
  assert.equal(pr.title, 'Исправить OLD-3')
  const page = (await anna.send(objects(issue.id) + '?limit=1')).json()
  assert.ok(page.next_cursor)
  assert.notEqual(
    (await anna.send(objects(issue.id) + '?limit=1&cursor=' + page.next_cursor)).json().data[0].id,
    page.data[0].id,
  )
  const denied = await ivan.send(objects(issue.id))
  assert.deepEqual(denied.json().data, [])
  assert.equal(denied.body.includes(origin), false)
  assert.equal((await ivan.send(endpoint(repository.id), post(event))).statusCode, 403)
  assert.equal(
    (await anna.send('/connections/' + repository.id, { method: 'DELETE', version: 1 })).statusCode,
    204,
  )
  assert.deepEqual((await anna.send(objects(issue.id))).json().data, [])
})

test('P4-04 P4-06 AC-P4-04: reverse delivery order, scoped services, first deployment, 14 days and a four-hour median', async (t) => {
  const { add, input, send, objects, anna, metrics } = await setupDev(t)
  const empty = await metrics()
  assert.equal(empty.median_seconds, null)
  const deploy = (key: string, build: string, done: number, environment = 'production', state = 'SUCCESS') =>
    input('DEPLOYMENT', key, {
      service: 'checkout',
      environment,
      build_ids: [build],
      state,
      completed_at: at(done),
    })
  for (const [index, hours] of [1, 3, 5, 20].entries()) {
    const issue = await add('Изменение ' + index)
    const deployment = deploy('d' + index, 'b' + index, hours)
    await send(deployment)
    await send(deployment)
    await send(input('BUILD', 'b' + index, { commit_ids: ['commit' + index] }))
    await send(input('COMMIT', 'commit' + index, { message: issue.key + ' Изменение', service: 'checkout' }))
    const linked = (await anna.send(objects(issue.id))).json<{ data: DevObject[] }>().data
    assert.deepEqual(linked.map((x) => x.kind).sort(), ['BUILD', 'COMMIT', 'DEPLOYMENT'])
  }
  await send(deploy('failed', 'b0', 3, 'production', 'FAILED'))
  for (const n of [0, 1]) await send(deploy('stage' + n, 'b' + n, 10, 'staging'))
  assert.deepEqual(await metrics(), {
    deployments: 4,
    frequency_per_week: 2,
    median_seconds: 14400,
    delivered: 4,
    omitted: 0,
  })
  assert.equal((await metrics('2027-02-01', '2027-02-15', 'staging')).deployments, 2)
  await send(deploy('d-duplicate', 'b0', 30))
  const repeat = await metrics()
  assert.equal(repeat.deployments, 5)
  assert.equal(repeat.median_seconds, 14400)
  const later = await metrics('2027-02-03', '2027-02-15')
  assert.equal(later.median_seconds, null)
  const bad = await add('Отрицательное время')
  await send(input('COMMIT', 'late', { service: 'checkout', message: bad.key }, 1, 15))
  await send(
    input('DEPLOYMENT', 'negative', {
      service: 'checkout',
      environment: 'production',
      commit_ids: ['late'],
      completed_at: at(12),
    }),
  )
  const measured = await metrics()
  assert.equal(measured.omitted, 1)
  assert.equal(measured.median_seconds, 14400)
  assert.equal(
    (await anna.send(project + '/delivery-metrics?service=a&environment=b&from=2027-02-02&to=2027-02-02'))
      .statusCode,
    422,
  )
})

test('P4-04 P4-05 AC-Q2-03: SHOP-42 release, sprint, PR merge, acknowledged change and frozen release notes', async (t) => {
  const { anna, ivan, db, repository, add, input, send, objects, plan } = await setupDev(t)
  const issue = await add('Проверка <script>alert(1)</script>', 3)
  assert.equal(issue.key, 'SHOP-42')
  async function release(name: string) {
    const row = await anna.send(project + '/releases', post({ name }))
    assert.equal(row.statusCode, 201, row.body)
    return row.json().id as string
  }
  const affected = await release('2.1'),
    fix = await release('2.2')
  const url = '/issues/' + issue.id,
    version = '/releases/' + fix
  const updated = await anna.send(url + '/releases', {
    method: 'PUT',
    version: issue.version,
    body: { fix_ids: [fix], affects_ids: [affected] },
  })
  assert.equal(updated.statusCode, 200, updated.body)
  assert.deepEqual(
    updated.json().releases.affects.map((r: { name: string }) => r.name),
    ['2.1'],
  )
  assert.deepEqual(
    updated.json().releases.fix.map((r: { name: string }) => r.name),
    ['2.2'],
  )
  const sprint = await plan('Апрель')
  assert.equal((await anna.send(sprint + '/members', members([issue.id]))).statusCode, 200)
  assert.equal((await anna.send(sprint + '/start', start())).statusCode, 200)
  const ready = async () => {
    const result = await anna.send(version + '/readiness')
    assert.equal(result.statusCode, 200, result.body)
    return result.json<ReleaseReadiness>()
  }
  assert.equal((await ready()).development?.incomplete, true)
  const pr = input('PULL_REQUEST', 'pull-15', { title: issue.key + ' Оплата', state: 'OPEN' }, 8)
  await send(pr)
  await send(pr)
  const final = await finish(anna, (await anna.send(url)).json<IssueDetail>())
  const before = await ready()
  assert.equal(before.development?.incomplete, false)
  assert.deepEqual(
    before.warnings.map((x) => x.kind),
    ['OPEN_PR'],
  )
  assert.equal(before.development?.issues[0]?.key, 'SHOP-42')
  assert.deepEqual((await ivan.send(version + '/readiness')).json().warnings, [])
  const confirm = (r: ReleaseReadiness) =>
    post(
      { open_policy: 'KEEP', preview_token: r.preview_token, acknowledged_ids: r.warnings.map((w) => w.id) },
      r.release.version,
    )
  await send({
    ...pr,
    delivery_id: randomUUID(),
    revision: 9,
    payload: { ...pr.payload, state: 'MERGED', approved: true },
  })
  assert.equal((await anna.send(version + '/publish', confirm(before))).statusCode, 409)
  const preview = (await anna.send(sprint + '/completion')).json()
  const closed = await anna.send(sprint + '/complete', complete(preview.preview_token, 3))
  assert.equal(closed.statusCode, 200, closed.body)
  assert.equal(closed.json().sprint.volume.done_estimate, 3)
  const now = await ready()
  assert.deepEqual(now.warnings, [])
  const command = confirm(now)
  const published = await anna.send(version + '/publish', command)
  assert.equal(published.statusCode, 200, published.body)
  assert.equal(published.json().items.length, 1)
  assert.equal((await anna.send(version + '/publish', command)).statusCode, 200)
  const rows = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('release_snapshots').select('id').where('release_id', '=', fix).execute(),
  )
  assert.equal(rows.length, 1)
  const links = (await anna.send(objects(issue.id))).json<{ data: DevObject[] }>().data
  assert.equal(links.length, 1)
  assert.equal(links[0]!.kind, 'PULL_REQUEST')
  assert.equal(links[0]!.state, 'MERGED')
  assert.ok(!links.some((row) => row.kind === 'DEPLOYMENT'))
  const edits = await anna.send(url, patch({ summary: 'После выпуска' }, final.version))
  assert.equal(edits.statusCode, 200, edits.body)
  const template = {
    name: 'Итоги спринта',
    fields: ['key', 'summary', 'type', 'status', 'resolution'],
    group_by: 'TYPE',
  }
  const templates = project + '/release-templates'
  assert.equal((await anna.send(templates, post(template))).statusCode, 201)
  assert.equal((await anna.send(templates, post(template))).statusCode, 409)
  assert.equal((await ivan.send(templates, post(template))).statusCode, 403)
  assert.equal((await ivan.send(templates)).json().data[0].name, template.name)
  const rendered = await anna.send(
    version + '/notes',
    post({ fields: template.fields, group_by: template.group_by, format: 'HTML' }),
  )
  assert.equal(rendered.statusCode, 200, rendered.body)
  const body = rendered.json().content as string
  assert.ok(body.includes('SHOP-42'))
  assert.ok(body.includes('&lt;script&gt;'))
  assert.ok(!body.includes('<script>') && !body.includes('После выпуска'))
  const md = await anna.send(
    version + '/notes',
    post({ fields: ['key', 'summary'], group_by: 'NONE', format: 'MARKDOWN' }),
  )
  assert.equal(md.statusCode, 200, md.body)
  assert.ok(md.json().content.includes('SHOP-42'))
  assert.ok(!md.json().content.includes('<script>'))
  await withTenant(db, smoke.north, (tx) =>
    tx
      .updateTable('connections')
      .set({ last_sync_at: new Date(0) })
      .where('id', '=', repository.id)
      .execute(),
  )
  assert.equal((await ready()).development?.incomplete, true)
})

test('P4-05: latest pipeline outcome, required review and repository rights on released snapshots', async (t) => {
  const { anna, ivan, add, input, send } = await setupDev(t)
  const issue = await finish(anna, await add('Заметки'))
  const id = (await anna.send(project + '/releases', post({ name: '3.0' }))).json().id as string
  const url = '/releases/' + id
  const set = await anna.send('/issues/' + issue.id + '/releases', {
    method: 'PUT',
    version: issue.version,
    body: { fix_ids: [id], affects_ids: [] },
  })
  assert.equal(set.statusCode, 200, set.body)
  await send(
    input('PULL_REQUEST', 'pr', {
      title: issue.key,
      state: 'MERGED',
      approved: false,
      review_required: true,
    }),
  )
  await send(input('BUILD', 'a', { issue_keys: [issue.key], state: 'FAILED', pipeline: 'ci' }, 1, 1))
  const inspect = async () => (await anna.send(url + '/readiness')).json<ReleaseReadiness>()
  assert.deepEqual((await inspect()).warnings.map((x) => x.kind).sort(), ['FAILED_BUILD', 'REVIEW_REQUIRED'])
  await send(input('BUILD', 'b', { issue_keys: [issue.key], state: 'SUCCESS', pipeline: 'ci' }, 1, 2))
  const r = await inspect()
  assert.deepEqual(
    r.warnings.map((x) => x.kind),
    ['REVIEW_REQUIRED'],
  )
  const request = post(
    { open_policy: 'KEEP', preview_token: r.preview_token, acknowledged_ids: r.warnings.map((w) => w.id) },
    r.release.version,
  )
  const published = await anna.send(url + '/publish', request)
  assert.equal(published.statusCode, 200, published.body)
  assert.equal((await anna.send(url)).json().snapshot.warnings.length, 1)
  assert.deepEqual((await ivan.send(url)).json().snapshot.warnings, [])
})

test('P4-05 X2-04: external notes require fresh destination and content confirmation and return one draft across retries', async (t) => {
  const { db, anna, ivan, runtime, connect, add } = await setupDev(t)
  const account = randomUUID(),
    access = randomUUID()
  const target = await connect({ provider: 'CONFLUENCE', external_account: account, access_token: access })
  const release = (await anna.send(project + '/releases', post({ name: '4.0' }))).json()
  const notes = '/releases/' + release.id + '/notes'
  const task = await add('Новая функция')
  const attached = await anna.send('/issues/' + task.id + '/releases', {
    method: 'PUT',
    version: task.version,
    body: { fix_ids: [release.id], affects_ids: [] },
  })
  assert.equal(attached.statusCode, 200)
  const input = {
    fields: ['key', 'summary'],
    format: 'MARKDOWN',
    group_by: 'TYPE',
    destination: { connection_id: target.id, space: '123' },
  }
  const preview = await anna.send(notes, post(input))
  assert.equal(preview.statusCode, 200, preview.body)
  const id = preview.json().preview_id
  assert.ok(id)
  assert.equal(preview.json().delivery_id, null)
  assert.equal((await ivan.send(notes + '/' + id)).statusCode, 404)
  assert.equal(
    (
      await anna.send(
        notes,
        post({ ...input, destination: { ...input.destination, space: '456' }, confirmed_preview_id: id }),
      )
    ).statusCode,
    409,
  )
  assert.equal(
    (await anna.send(notes, post({ ...input, fields: ['summary'], confirmed_preview_id: id }))).statusCode,
    409,
  )
  const request = post({ ...input, confirmed_preview_id: id })
  const saved = await anna.send(notes, request)
  assert.equal(saved.statusCode, 200, saved.body)
  const delivery = saved.json().delivery_id
  assert.ok(delivery)
  assert.equal((await anna.send(notes, { ...request, key: randomUUID() })).json().delivery_id, delivery)
  const link = 'https://demo.atlassian.net/wiki/spaces/X/pages/123'
  let count = 0
  const send: ProviderTransport = async (action, key) => {
    count++
    assert.equal(action.auth.external_account, account)
    assert.equal(action.auth.access_token, access)
    assert.equal(action.provider, 'CONFLUENCE')
    assert.equal(key, delivery)
    assert.ok(action.content.includes(task.key))
    return { status: 201, url: link }
  }
  const drain = () =>
    drainOnce(db, {
      tenantId: smoke.north,
      maxPerTenant: 100,
      handlers: integrationHandlers(db, runtime, undefined, send),
    })
  await drain()
  await drain()
  assert.equal(count, 1)
  const fetched = (await anna.send(notes + '/' + id)).json()
  assert.equal(fetched.delivery_state, 'SUCCEEDED')
  assert.equal(fetched.draft_url, link)
  const replay = await anna.send(notes, request)
  assert.equal(replay.json().draft_url, link)
  assert.equal(replay.json().delivery_id, delivery)
  const queued = (await anna.send(notes, post(input))).json().preview_id
  const old = await anna.send(notes, post({ ...input, confirmed_preview_id: queued }))
  assert.ok(old.json().delivery_id)
  const changed = await anna.send(
    '/issues/' + task.id,
    patch({ summary: 'Исправленное описание' }, attached.json().version),
  )
  assert.equal(changed.statusCode, 200)
  await drain()
  assert.equal(count, 1)
  assert.equal((await anna.send(notes + '/' + queued)).statusCode, 409)
  const status = await withTenant(db, smoke.north, (tx) =>
    tx
      .selectFrom('deliveries')
      .select(['state', 'error_code'])
      .where('id', '=', old.json().delivery_id)
      .executeTakeFirstOrThrow(),
  )
  assert.deepEqual(status, { state: 'FAILED', error_code: 'VALIDATION_ERROR' })

  const core = await anna.send('/organization/features', {
    method: 'PUT',
    body: { profile: 'CORE' },
    version: 1,
  })
  assert.equal(core.statusCode, 200, core.body)
  assert.equal((await anna.send(notes, request)).json().code, 'FEATURE_DISABLED')
  assert.equal((await anna.send(notes + '/' + queued)).json().code, 'FEATURE_DISABLED')
  assert.equal((await anna.send(notes, post({ ...input, destination: undefined }))).statusCode, 200)
  assert.equal((await anna.send(project + '/release-templates')).statusCode, 200)
})
