import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHmac } from 'node:crypto'
import { setup, post, project } from '../fixtures/sprints.js'
import { smoke } from '../fixtures/api.js'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { Connection } from '../../packages/contracts/src/integrations.js'
import type { IssueDetail, Transition } from '../../packages/contracts/src/types.js'
import type { DevObject } from '../../packages/contracts/src/development.js'
import type {
  AdapterManifest,
  ServiceOption,
  ExternalLink,
  ExternalUser,
  ChatProposal,
} from '../../packages/contracts/src/provider-actions.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import { integrationHandlers } from '../../apps/worker/src/integrations.js'
import type { ProviderAction } from '../../packages/adapters/src/provider-requests.js'

type Bound = Connection & { signing_secret: string }
const project_id = p.north
const topic = 'T123'
const user = 'U45'
const slackText = (text: string, ts = '1712345678.00001') => ({
  type: 'event_callback',
  event_id: randomUUID(),
  team_id: topic,
  event: { type: 'app_mention', channel: 'C121', user, ts, text: '<@B11> ' + text },
})
const remove = (version = 1) => ({ method: 'DELETE' as const, version })
const messages = '/chat/requests'
const options = project + '/service-options'
const links = (id: string) => '/issues/' + id + '/integrations'
const notify = (id: string) => '/issues/' + id + '/notify-chat'
const map = (c: Bound) => '/connections/' + c.id + '/mappings'
const dev = (id: string) => '/issues/' + id + '/development'

async function fixture(t: TestContext) {
  const f = await setup(t)
  const connect = async (provider: Connection['provider'], extra: Record<string, unknown> = {}) => {
    const response = await f.anna.send(
      '/connections',
      post({
        provider,
        name: 'Связь ' + provider,
        external_account: topic,
        access_token: 'access-for-tests',
        project_ids: [project_id],
        scopes: ['read', 'write', 'send'],
        ...extra,
      }),
    )
    assert.equal(response.statusCode, 201, response.statusCode === 201 ? '' : response.body)
    return response.json<Bound>()
  }
  const sign = (c: Bound, body: unknown, headers: Record<string, string> = {}) => {
    const payload = JSON.stringify(body)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const mac = (secret: string | Buffer = c.signing_secret) => createHmac('sha256', secret)
    const native: Record<string, string> = {}
    switch (c.provider) {
      case 'GITHUB':
        native['x-hub-signature-256'] = 'sha256=' + mac().update(payload).digest('hex')
        native['x-github-delivery'] = randomUUID()
        break
      case 'GITLAB':
        native['webhook-timestamp'] = timestamp
        native['webhook-id'] = randomUUID()
        native['webhook-signature'] =
          'v1,' +
          mac(Buffer.from(c.signing_secret.slice(6), 'base64'))
            .update(native['webhook-id'] + '.' + timestamp + '.' + payload)
            .digest('base64')
        break
      case 'SLACK':
        native['x-slack-request-timestamp'] = timestamp
        native['x-slack-signature'] =
          'v0=' +
          mac()
            .update('v0:' + timestamp + ':' + payload)
            .digest('hex')
        break
      case 'TEAMS':
        native.authorization =
          'HMAC ' + mac(Buffer.from(c.signing_secret, 'base64')).update(payload).digest('base64')
        break
    }
    return f.server.inject({
      method: 'POST',
      url: '/api/v1/hooks/' + c.id,
      headers: { 'content-type': 'application/json', ...native, ...headers },
      payload,
    })
  }
  const outbound: ProviderAction[] = []
  const drain = () =>
    drainOnce(f.db, {
      tenantId: smoke.north,
      maxPerTenant: 100,
      handlers: integrationHandlers(f.db, f.runtime, undefined, async (action) => {
        outbound.push(action)
        return { status: 200 }
      }),
    })
  const bind = async (c: Bound, external_id = user, user_id: string = smoke.ivan, source_revision = 1) => {
    const response = await f.anna.send(map(c), post({ external_id, user_id, source_revision }))
    assert.equal(response.statusCode, 201, response.body)
    return response.json<ExternalUser>()
  }
  return { ...f, connect, sign, drain, outbound, bind }
}

test('X2-04 Slack: authenticated message, account mapping, one confirmed task and one outbound notification', async (t) => {
  const { anna, ivan, db, connect, sign, drain, outbound, bind } = await fixture(t)
  const c = await connect('SLACK')
  const challenge = await sign(c, { type: 'url_verification', challenge: 'verify-request' })
  assert.equal(challenge.statusCode, 200)
  assert.deepEqual(challenge.json(), { challenge: 'verify-request' })
  assert.equal(
    (await sign(c, { type: 'url_verification', challenge: 'bad' }, { 'x-slack-signature': 'wrong' }))
      .statusCode,
    401,
  )
  const event = slackText('task Разобрать возвраты')
  assert.equal((await sign(c, event)).statusCode, 403)
  assert.equal((await sign(c, { ...event, team_id: 'T999' })).statusCode, 403)
  assert.equal((await sign(c, { ...event, event: { ...event.event, bot_id: 'B11' } })).statusCode, 422)
  assert.equal(
    (await ivan.send(map(c), post({ external_id: user, user_id: smoke.ivan, source_revision: 1 })))
      .statusCode,
    403,
  )
  const mapping = await bind(c)
  assert.deepEqual((await anna.send(map(c))).json().data, [mapping])
  assert.deepEqual(await bind(c), mapping)
  assert.equal(
    (await anna.send(map(c), post({ external_id: user, user_id: smoke.anna, source_revision: 1 })))
      .statusCode,
    409,
  )
  const mapped = await bind(c, user, smoke.ivan, 2)
  assert.equal(mapped.id, mapping.id)
  const published = await sign(c, event)
  assert.equal(published.statusCode, 202, published.body)
  assert.deepEqual((await sign(c, event)).json(), published.json())
  assert.equal((await sign(c, { ...event, event: { ...event.event, text: 'изменено' } })).statusCode, 409)
  assert.equal((await sign(c, { ...event, event_id: randomUUID() })).json().state, 'IGNORED')
  assert.deepEqual((await anna.send(messages)).json().data, [])
  const list = await ivan.send(messages + '?project_id=' + project_id)
  assert.equal(list.statusCode, 200, list.body)
  const proposals = list.json<{ data: ChatProposal[] }>().data
  assert.equal(proposals.length, 1)
  const q = proposals[0]!
  assert.equal(q.message_text, 'Разобрать возвраты')
  assert.ok(q.message_url.startsWith('https://app.slack.com/'))
  const path = messages + '/' + q.id + '/confirm'
  const confirmation = post(
    { project_id, type_id: p.bug, summary: 'Оформить возвраты', description: q.message_text },
    q.version,
  )
  assert.equal((await anna.send(path, confirmation)).statusCode, 404)
  assert.equal(
    (await ivan.send(path, post({ ...(confirmation.body as object), project_id: randomUUID() }, q.version)))
      .statusCode,
    404,
  )
  const result = await ivan.send(path, confirmation)
  assert.equal(result.statusCode, 200, result.body)
  const issueId = result.json().issue_id as string
  assert.deepEqual((await ivan.send(path, confirmation)).json(), result.json())
  assert.equal((await ivan.send(path, { ...confirmation, key: randomUUID() })).statusCode, 412)
  assert.deepEqual((await ivan.send(messages)).json().data, [])
  assert.equal((await sign(c, event)).json().state, 'APPLIED')
  const issue = (await ivan.send('/issues/' + issueId)).json<IssueDetail>()
  assert.equal(issue.summary, 'Оформить возвраты')
  const link = (await ivan.send(links(issueId))).json<{ data: ExternalLink[] }>().data[0]!
  assert.equal(link.kind, 'MESSAGE')
  assert.equal(link.url, q.message_url)
  assert.deepEqual((await ivan.send(options)).json().data, [
    { id: c.id, name: c.name, provider: 'SLACK', can_notify: true, can_link: false, can_write: false },
  ])
  const request = post({ connection_id: c.id, destination: 'C121' })
  const queued = await ivan.send(notify(issueId), request)
  assert.equal(queued.statusCode, 202, queued.body)
  assert.deepEqual((await ivan.send(notify(issueId), request)).json(), queued.json())
  await drain()
  await drain()
  assert.equal(outbound.length, 1)
  assert.equal(outbound[0]?.provider, 'SLACK')
  assert.equal(outbound[0]?.destination, 'C121')
  assert.ok(outbound[0]?.content.includes(issue.key))
  const blocked = await ivan.send(notify(issueId), post(request.body))
  assert.equal(blocked.statusCode, 202)
  assert.equal((await anna.send(map(c) + '/' + mapped.id, remove(mapped.version))).statusCode, 204)
  assert.equal((await sign(c, event)).statusCode, 403)
  assert.equal((await ivan.send(notify(issueId), post(request.body))).statusCode, 403)
  assert.deepEqual((await ivan.send(links(issueId))).json().data, [])
  await drain()
  assert.equal(outbound.length, 1)
  await withTenant(db, smoke.north, async (tx) => {
    const state = await tx
      .selectFrom('deliveries')
      .select('state')
      .where('id', '=', blocked.json().delivery_id)
      .executeTakeFirstOrThrow()
    assert.equal(state.state, 'FAILED')
    const rows = await tx
      .selectFrom('issues')
      .select('id')
      .where('summary', '=', 'Оформить возвраты')
      .execute()
    assert.equal(rows.length, 1)
  })
})

test('X2-04 Teams: native HMAC, exact user grant, stale and forbidden transitions, signed and replayed actions', async (t) => {
  const { anna, ivan, connect, bind, sign, add, outbound, drain } = await fixture(t)
  const c = await connect('TEAMS')
  const issue = await add('Проверить переход из Teams')
  const path = '/issues/' + issue.id
  const tr = (await ivan.send(path + '/transitions'))
    .json<{ data: Transition[] }>()
    .data.find((x) => x.to_status.code === 'DOING')!
  const command = 'transition ' + issue.id + ' ' + issue.version + ' ' + tr.id
  const incoming = (text: string, actor = user) => ({
    id: randomUUID(),
    type: 'message',
    timestamp: new Date().toISOString(),
    text: '<at>Контур</at> ' + text,
    from: { id: 'aad:' + actor, aadObjectId: actor },
    channelData: { team: { id: '19:opaque', aadGroupId: topic }, channel: { id: '19:main@thread.tacv2' } },
  })
  const message = incoming('Задача из сообщения')
  assert.equal((await sign(c, message, { authorization: 'HMAC invalid' })).statusCode, 401)
  assert.equal((await sign(c, { ...message, timestamp: '2021-01-01T10:00:00Z' })).statusCode, 401)
  assert.equal(
    (await sign(c, { ...message, channelData: { ...message.channelData, team: { id: 'wrong' } } }))
      .statusCode,
    403,
  )
  await bind(c)
  await bind(c, 'viewer', smoke.elena)
  const proposal = await sign(c, message)
  assert.equal(proposal.statusCode, 202, proposal.body)
  const list = (await ivan.send(messages)).json<{ data: ChatProposal[] }>().data
  assert.equal(list.length, 1)
  assert.equal(list[0]!.provider, 'TEAMS')
  assert.equal(list[0]!.message_text, 'Задача из сообщения')
  assert.match(list[0]!.message_url, /^https:\/\/teams.microsoft.com\/l\/message\//)
  assert.equal((await sign(c, incoming(command, 'viewer'))).statusCode, 403)
  assert.equal((await sign(c, incoming('transition bad'))).statusCode, 422)
  assert.equal((await sign(c, incoming('transition ' + issue.id + ' 99 ' + tr.id))).statusCode, 412)
  assert.equal((await anna.send(path)).json().version, issue.version)
  const action = incoming(command)
  const applied = await sign(c, action)
  assert.equal(applied.statusCode, 202, applied.body)
  assert.equal(applied.json().state, 'APPLIED')
  assert.deepEqual((await sign(c, action)).json(), applied.json())
  assert.equal((await ivan.send(path)).json().version, issue.version + 1)
  const send = post({ connection_id: c.id, destination: '19:main@thread.tacv2' })
  assert.equal((await anna.send(notify(issue.id), send)).statusCode, 202)
  await drain()
  assert.equal(outbound[0]?.provider, 'TEAMS')
  assert.equal((await anna.send('/connections/' + c.id, remove())).statusCode, 204)
  assert.equal((await sign(c, action)).statusCode, 404)
  assert.deepEqual((await ivan.send(messages)).json().data, [])
  assert.equal((await anna.send(path)).statusCode, 200)
})

test('X2-04 Confluence: page id, current readers, URL origin, user-specific service options, visibility after revoke', async (t) => {
  const { anna, ivan, connect, add } = await fixture(t)
  const manifests = await anna.send('/providers')
  assert.equal(manifests.statusCode, 200, manifests.body)
  const choices = manifests.json<{ providers: AdapterManifest[] }>().providers
  assert.equal(choices.length, 10)
  assert.equal(choices.find((x) => x.provider === 'GITHUB')?.execute, false)
  assert.equal(choices.find((x) => x.provider === 'PUSH')?.revoke, true)
  assert.equal(choices.find((x) => x.provider === 'FILES')?.pull_page, true)
  assert.equal((await ivan.send('/providers')).statusCode, 403)
  const c = await connect('CONFLUENCE', { scopes: ['read', 'write'] })
  const shared = await connect('CONFLUENCE', { scopes: ['read'], reader_ids: [smoke.ivan] })
  const sheets = await connect('SHEETS', { scopes: ['write'] })
  const issue = await add('Связь с базой знаний')
  const path = links(issue.id)
  const owner = (await anna.send(options)).json<{ data: ServiceOption[] }>().data
  assert.equal(owner.length, 3)
  assert.equal(owner.find((x) => x.id === sheets.id)?.can_write, true)
  assert.equal(owner.find((x) => x.id === shared.id)?.can_write, false)
  const visible = (await ivan.send(options)).json<{ data: ServiceOption[] }>().data
  assert.deepEqual(visible, [
    {
      id: shared.id,
      name: shared.name,
      provider: 'CONFLUENCE',
      can_notify: false,
      can_link: true,
      can_write: false,
    },
  ])
  const url = 'https://company.atlassian.net/wiki/spaces/OPS/pages/992'
  const page = {
    connection_id: c.id,
    external_id: '992',
    url: url + '?share=secret#note',
    title: 'Закрытый протокол',
  }
  assert.equal((await ivan.send(path, post(page))).statusCode, 404)
  assert.equal((await anna.send(path, post({ ...page, external_id: '991' }))).statusCode, 422)
  assert.equal(
    (await anna.send(path, post({ ...page, url: 'https://atlassian.net.example/wiki/pages/992' })))
      .statusCode,
    422,
  )
  assert.equal((await anna.send(path, post({ ...page, connection_id: sheets.id }))).statusCode, 403)
  const result = await anna.send(path, post(page))
  assert.equal(result.statusCode, 201, result.body)
  assert.equal(result.json().url, url)
  assert.equal((await anna.send(path, post(page))).statusCode, 409)
  assert.equal((await ivan.send(path + '/' + result.json().id, remove())).statusCode, 404)
  const second = await ivan.send(
    path,
    post({ ...page, connection_id: shared.id, title: 'Открытая страница' }),
  )
  assert.equal(second.statusCode, 201, second.body)
  const items = await ivan.send(path)
  assert.deepEqual(items.json().data, [second.json()])
  assert.ok(!items.body.includes(page.title))
  const first = (await anna.send(path + '?limit=1')).json()
  assert.ok(first.next_cursor)
  assert.notEqual(
    (await anna.send(path + '?limit=1&cursor=' + first.next_cursor)).json().data[0].id,
    first.data[0].id,
  )
  assert.equal((await ivan.send(path + '/' + second.json().id, remove(7))).statusCode, 412)
  assert.equal((await ivan.send(path + '/' + second.json().id, remove())).statusCode, 204)
  assert.equal((await anna.send('/connections/' + c.id, remove())).statusCode, 204)
  assert.deepEqual((await anna.send(path)).json().data, [])
  assert.equal((await anna.send('/issues/' + issue.id)).statusCode, 200)
})

test('X2-04 P4-04: GitHub and GitLab native repository bindings, batch receipts, pipelines and review state', async (t) => {
  const { anna, ivan, sign, add, connect } = await fixture(t)
  const account = 'acme/shop'
  const github = await connect('GITHUB', { scopes: ['read', 'write'], external_account: account })
  const gitlab = await connect('GITLAB', {
    scopes: ['read', 'write'],
    external_account: account,
    reader_ids: [smoke.ivan],
  })
  const issue = await add('Нативные события репозитория')
  const repository = { full_name: account, html_url: 'https://github.com/' + account, pushed_at: 1750000000 }
  const project = { path_with_namespace: account, web_url: 'https://gitlab.com/' + account }
  const at = '2027-01-03T10:00:00Z'
  const commit = (url: string) => ({ id: 'cafe', message: issue.key + ' fix checkout', timestamp: at, url })
  const common = { ref: 'refs/heads/feat/' + issue.key + '-checkout' }
  const githubPush = { repository, ...common, commits: [commit(repository.html_url + '/commit/cafe')] }
  const header = { 'x-github-delivery': randomUUID(), 'x-github-event': 'push' }
  assert.equal((await sign(github, { repository }, { 'x-github-event': 'ping' })).json().state, 'IGNORED')
  assert.equal(
    (await sign(github, { ...githubPush, repository: { ...repository, full_name: 'other/shop' } }, header))
      .statusCode,
    403,
  )
  assert.equal(
    (await sign(github, githubPush, { ...header, 'x-hub-signature-256': 'invalid' })).statusCode,
    401,
  )
  const receipt = await sign(github, githubPush, header)
  assert.equal(receipt.statusCode, 202, receipt.body)
  assert.deepEqual((await sign(github, githubPush, header)).json(), receipt.json())
  assert.equal((await sign(github, { ...githubPush, extra: true }, header)).statusCode, 409)
  assert.equal(
    (await sign(github, { ...githubPush, ref: 'refs/tags/v3' }, { 'x-github-event': 'push' })).statusCode,
    422,
  )
  const pr = {
    repository,
    pull_request: {
      number: 8,
      html_url: repository.html_url + '/pull/8',
      title: issue.key + ' проверка',
      state: 'open',
      updated_at: at,
      head: { ref: 'fixes', sha: 'cafe' },
    },
  }
  assert.equal((await sign(github, pr, { 'x-github-event': 'pull_request' })).json().state, 'APPLIED')
  const reviewed = { ...pr, review: { state: 'approved', submitted_at: '2027-01-03T11:00:00Z' } }
  assert.equal(
    (await sign(github, reviewed, { 'x-github-event': 'pull_request_review' })).json().state,
    'APPLIED',
  )
  assert.equal((await sign(github, pr, { 'x-github-event': 'pull_request' })).json().state, 'IGNORED')
  const run = {
    id: 77,
    name: 'CI',
    html_url: repository.html_url + '/actions/runs/77',
    head_sha: 'cafe',
    status: 'completed',
    created_at: at,
    updated_at: at,
    conclusion: 'failure',
  }
  assert.equal(
    (await sign(github, { repository, workflow_run: run }, { 'x-github-event': 'workflow_run' })).json()
      .state,
    'APPLIED',
  )
  const push = {
    project,
    object_kind: 'push',
    ...common,
    commits: [commit(project.web_url + '/-/commit/cafe')],
  }
  assert.equal(
    (await sign(gitlab, { ...push, project: { ...project, path_with_namespace: 'elsewhere/shop' } }))
      .statusCode,
    403,
  )
  assert.equal((await sign(gitlab, { ...push, project_id: randomUUID() })).statusCode, 404)
  const pushed = await sign(gitlab, push)
  assert.equal(pushed.statusCode, 202, pushed.body)
  const mr = {
    iid: 87,
    url: project.web_url + '/-/merge_requests/87',
    title: issue.key + ' счёт',
    state: 'opened',
    updated_at: at,
    source_branch: 'fixes',
    last_commit: { id: 'cafe' },
  }
  assert.equal(
    (await sign(gitlab, { project, object_kind: 'merge_request', object_attributes: mr })).json().state,
    'APPLIED',
  )
  const pipe = { id: 22, sha: 'cafe', created_at: at, finished_at: at, status: 'success' }
  assert.equal(
    (await sign(gitlab, { project, object_kind: 'pipeline', object_attributes: pipe })).json().state,
    'APPLIED',
  )
  const all = (await anna.send(dev(issue.id))).json<{ data: DevObject[] }>().data
  assert.equal(all.length, 8)
  assert.equal(all.find((x) => x.external_id === '8')?.approved, true)
  assert.equal(all.find((x) => x.external_id === '77')?.state, 'FAILED')
  assert.equal(all.find((x) => x.external_id === '22')?.state, 'SUCCESS')
  assert.equal(all.filter((x) => x.kind === 'COMMIT').length, 2)
  const partial = (await ivan.send(dev(issue.id))).json<{ data: DevObject[] }>().data
  assert.equal(partial.length, 4)
  assert.ok(partial.every((x) => x.connection_id === gitlab.id))
  const flag = {
    kind: 'FEATURE_FLAG',
    delivery_id: randomUUID(),
    external_id: 'FLAG',
    revision: 1,
    occurred_at: at,
    payload: { issue_keys: [issue.key], url: repository.html_url + '/flag', state: 'ON' },
  }
  assert.equal((await sign(github, flag)).json().state, 'APPLIED')
  assert.equal((await sign(github, flag)).json().state, 'APPLIED')
  assert.equal((await sign(github, { ...flag, revision: 2 })).statusCode, 409)
  assert.equal((await sign(gitlab, { project, object_kind: 'unrelated' })).statusCode, 422)
})
