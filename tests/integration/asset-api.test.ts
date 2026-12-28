import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type {
  Asset,
  AssetSchema,
  AssetSchemaList,
  AssetLinkGroup,
  AssetHistory,
  AssetSummary,
  IssueAssets,
  AssetRequest,
  PersonalAssetLoan,
} from '../../packages/contracts/src/assets.js'
import type { Page } from '../../packages/contracts/src/client.js'
import type { IssueRef, Person } from '../../packages/contracts/src/types.js'
import { smoke } from '../fixtures/api.js'
import { post, patch } from '../fixtures/workflow.js'
import { put, send } from '../fixtures/service-sla.js'
import { assetFixture, assetRoot as root, schemaRoot as schemas } from '../fixtures/assets.js'

test('S3-01 · HTTP схем и реестра, поиск и курсоры пользователей, актуальные гранты поверх повторяемых команд', async (t) => {
  const f = await assetFixture(t)
  const command = post({ ...f.definition, key: 'IT2', name: 'Вторая схема' })
  const created = await send<AssetSchema>(f.admin, schemas, command, 201)
  assert.deepEqual(await send(f.admin, schemas, command, 201), created)
  const path = schemas + '/' + created.id
  assert.deepEqual(await send(f.admin, path), created)
  await send(f.agent, schemas, command, 403)
  await send(f.viewer, path, put(command.body, 1), 403)
  const edited = await send<AssetSchema>(
    f.admin,
    path,
    put({ ...(command.body as typeof f.definition), name: 'Новая' }, 1),
  )
  assert.equal(edited.version, 2)
  await send(f.admin, path, put(command.body, 1), 412)
  const url = schemas + '?project_id=' + f.project_id + '&limit=1'
  const first = await send<AssetSchemaList>(f.admin, url)
  assert.equal(first.can_manage, true)
  const later = await send<AssetSchemaList>(f.admin, url + '&cursor=' + first.next_cursor)
  assert.deepEqual([first.data[0]?.key, later.data[0]?.key], ['IT', 'IT2'])
  const safe = await send<AssetSchemaList>(f.viewer, schemas)
  assert.equal(safe.can_manage, false)
  assert.equal(JSON.stringify(safe).includes('secret'), false)
  const candidates = path + '/users?limit=1'
  const users = await send<Page<Person>>(f.agent, candidates)
  const more = await send<Page<Person>>(f.agent, candidates + '&cursor=' + users.next_cursor)
  assert.notEqual(users.data[0]?.id, more.data[0]?.id)
  assert.deepEqual(
    (await send<Page<Person>>(f.agent, path + '/users?q=' + encodeURIComponent('ивАн'))).data.map(
      (p) => p.id,
    ),
    [smoke.ivan],
  )
  const body = post(f.body('КА-001'))
  const item = await send<Asset>(f.agent, root, body, 201)
  assert.deepEqual(await send(f.agent, root, body, 201), item)
  await send(f.viewer, root, body, 403)
  await send(f.agent, root, post({ ...f.body('BAD'), type_id: randomUUID() }), 404)
  await send(f.agent, root, post({ ...f.body('INVALID'), attributes: {} }), 422)
  await send(f.agent, root, post(f.body('SECOND', 'ка001')), 409)
  await send(f.agent, root, post(f.body('КА-002')), 201)
  const list =
    root +
    '?schema_id=' +
    f.schema.id +
    '&type_id=' +
    f.laptop.id +
    '&q=' +
    encodeURIComponent('ка-') +
    '&limit=1'
  const initial = await send<Page<AssetSummary>>(f.viewer, list)
  assert.equal(initial.data[0]?.id, item.id)
  const second = await send<Page<AssetSummary>>(f.viewer, list + '&cursor=' + initial.next_cursor)
  assert.equal(second.data[0]?.asset_key, 'КА-002')
  const asset = root + '/' + item.id
  const changed = await send<Asset>(f.agent, asset, patch({ attributes: { ram_gb: 16 } }, 1))
  assert.equal(changed.version, 2)
  await send(f.agent, asset, patch({ attributes: { ram_gb: 32 } }, 1), 412)
  const history = await send<Page<AssetHistory>>(f.viewer, asset + '/history?limit=1')
  const previous = await send<Page<AssetHistory>>(
    f.viewer,
    asset + '/history?limit=1&cursor=' + history.next_cursor,
  )
  assert.deepEqual([history.data[0]!.version, previous.data[0]!.version], [2, 1])
  await f.permit([smoke.anna], 2)
  await send(f.agent, root, body, 403)
  await send(f.agent, asset, patch({ status: 'REPAIR' }, 2), 403)
  await send(f.viewer, list + '&cursor=' + initial.next_cursor, undefined, 409)
  await send(f.admin, '/organization/features', put({ profile: 'CORE' }, 1))
  for (const endpoint of [schemas, asset, root, asset + '/history', asset + '/links', asset + '/issues'])
    await send(f.viewer, endpoint, undefined, 403)
  await send(f.customer, asset, undefined, 403)
})

test('S3-01 · HTTP явные связи различают исходящие и входящие рёбра, автоматические и скрытые атрибуты', async (t) => {
  const f = await assetFixture(t)
  const a = await f.register('A'),
    b = await f.register('B')
  const links = root + '/' + a.id + '/links'
  const result = await send<Asset>(f.agent, links, post({ target_id: b.id, kind: 'USES' }, 1))
  assert.equal(result.version, 2)
  const out = await send<Page<AssetLinkGroup>>(f.agent, links + '?direction=OUT')
  const incoming = await send<Page<AssetLinkGroup>>(f.agent, root + '/' + b.id + '/links?direction=IN')
  assert.equal(out.data[0]!.asset.id, b.id)
  assert.equal(incoming.data[0]!.asset.id, a.id)
  const edge = out.data[0]!.edges[0]!.id
  const url = links + '/' + edge
  await send(f.agent, url, { method: 'DELETE', version: 1 }, 412)
  await send(f.agent, url, { method: 'DELETE', version: 2 }, 204)
  assert.equal((await send<Page<AssetLinkGroup>>(f.agent, links)).data.length, 0)
  const current = await send<Asset>(f.viewer, root + '/' + a.id)
  assert.equal(current.version, 3)
})

test('S3-02 AC-S3-01 · HTTP поля задачи и выдачи обрабатывают конфликт агента, повтор и независимость прав клиента', async (t) => {
  const f = await assetFixture(t)
  const a = await f.register('L-1'),
    b = await f.register('L-2')
  const request = await f.create()
  const details = await send<{ issue_id: string }>(f.agent, '/service/requests/' + request.id)
  const field = '/issues/' + details.issue_id + '/assets'
  const current = await send<IssueAssets>(f.agent, field)
  assert.deepEqual(current.data, [])
  assert.equal(current.can_manage, true)
  const linked = await send<IssueAssets>(f.agent, field, post({ asset_id: a.id }, current.issue_version))
  assert.equal(linked.data[0]!.owner_id, null)
  await send(f.viewer, field, post({ asset_id: b.id }, linked.issue_version), 403)
  const removed = await send<IssueAssets>(f.agent, field + '/' + a.id, {
    method: 'DELETE',
    version: linked.issue_version,
  })
  assert.equal(removed.data.length, 0)
  const data = { request_id: request.id, recipient_id: f.customer_id }
  const url = root + '/' + b.id
  const cmd = post(data, 1)
  await send(f.agent, url + '/loans', post({ ...data, recipient_id: f.second_id }, 1), 404)
  await send(f.viewer, url + '/loans', cmd, 403)
  const responses = await Promise.all([
    f.agent.send(url + '/loans', cmd),
    f.admin.send(url + '/loans', post(data, 1)),
  ])
  assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 412])
  const winner = responses.find((r) => r.statusCode === 200)!.json<Asset>()
  assert.equal(winner.owner_id, f.customer_id)
  if (responses[0].statusCode === 200) assert.deepEqual(await send(f.agent, url + '/loans', cmd), winner)
  const page = await send<Page<IssueRef>>(f.agent, url + '/issues')
  assert.equal(page.data[0]?.id, details.issue_id)
  const closing = post({ loan_id: winner.active_loan!.id, disposition: 'REPAIR' }, 2)
  const returned = await send<Asset>(f.agent, url + '/returns', closing)
  assert.equal(returned.status, 'REPAIR')
  assert.deepEqual(await send(f.agent, url + '/returns', closing), returned)
  await send(f.agent, url + '/returns', post({ loan_id: randomUUID(), disposition: 'AVAILABLE' }, 3), 404)
  await send(f.admin, url + '/loans', post(data, returned.version), 409)
  const request2 = await f.create()
  const listUrl = root + '/' + a.id + '/requests?limit=1'
  const start = await send<Page<AssetRequest>>(f.agent, listUrl)
  const end = await send<Page<AssetRequest>>(f.agent, listUrl + '&cursor=' + start.next_cursor)
  assert.deepEqual(new Set([start.data[0]?.id, end.data[0]?.id]), new Set([request.id, request2.id]))
  await send(f.agent, root + '/' + a.id + '/loans', post(data, 3))
  const portal = '/portal/help/requests/' + request.id + '/loans?limit=1'
  const mine = await send<Page<PersonalAssetLoan>>(f.customer, portal)
  const other = await send<Page<PersonalAssetLoan>>(f.customer, portal + '&cursor=' + mine.next_cursor)
  assert.deepEqual(new Set([mine.data[0]?.asset_key, other.data[0]?.asset_key]), new Set(['L-1', 'L-2']))
  await send(f.second, portal, undefined, 404)
})
