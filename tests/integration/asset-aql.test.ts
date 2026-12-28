import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { smoke, type Browser } from '../fixtures/api.js'
import { assetFixture, assetDefinition } from '../fixtures/assets.js'
import { call, post, put } from '../fixtures/service-wire.js'
import type { AssetSummary, AssetInput } from '../../packages/contracts/src/assets.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { saveAssetSchema } from '../../packages/domain/src/asset-schema.js'
import { saveAsset } from '../../packages/domain/src/assets.js'

type Page = { data: AssetSummary[]; next_cursor: string | null; has_more: boolean }
const endpoint = '/assets/search'
const forSchema =
  (schema_id: string) =>
  (aql: string, options: { cursor?: string; limit?: number } = {}) => ({
    method: 'POST' as const,
    body: { schema_id, aql, ...options },
  })
test('S3-03: schema-typed AQL, operator precedence, three-valued predicates, direct neighbours and scoped cursors', async (t) => {
  const f = await assetFixture(t)
  const build = forSchema(f.schema.id)
  const register = (input: AssetInput) => f.run(smoke.anna, (tx, actor) => saveAsset(tx, actor, input))
  const a = await register({
    ...f.body('A'),
    owner_id: smoke.ivan,
    attributes: {
      serial_number: 'sn-404',
      ram_gb: 16,
      purchased: '2024-02-29',
      encrypted: true,
      model: 'B',
      secret: 'only agent',
      user: smoke.anna,
    },
  })
  const b = await register({
    ...f.body('B'),
    status: 'REPAIR',
    attributes: { serial_number: 'SN-B', ram_gb: 8.5, model: 'A', encrypted: false, related: a.id },
  })
  const c = await register({ ...f.body('C'), attributes: { serial_number: 'SN-C', related: b.id } })
  await register({ ...f.body('D'), type_id: f.schema.types.find((i) => i.key === 'Screen')!.id })
  const keys = async (aql: string, user: Browser = f.agent) =>
    (await call<Page>(user, endpoint, build(aql))).data.map((r) => r.asset_key)
  assert.deepEqual(await keys('type = "Laptop" AND status = "AVAILABLE" AND attr.ram_gb >= 16'), ['A'])
  assert.deepEqual(await keys('NOT attr.ram_gb < 16'), ['A'])
  assert.deepEqual(await keys('attr.ram_gb IS EMPTY'), ['C', 'D'])
  assert.deepEqual(await keys('attr.ram_gb != 8.5'), ['A'])
  assert.deepEqual(await keys('attr.ram_gb IN (8.5,-1,16) AND NOT attr.encrypted = true'), ['B'])
  assert.deepEqual(await keys('attr.model IN ("A","B") or status = "REPAIR" and attr.encrypted = true'), [
    'A',
    'B',
  ])
  assert.deepEqual(await keys('(attr.model = "B" OR status = "REPAIR") AND attr.encrypted = FALSE'), ['B'])
  assert.deepEqual(await keys('attr.purchased > 2023-12-30 AND attr.purchased <= "2024-02-29"'), ['A'])
  assert.deepEqual(await keys('attr.serial_number = "sn-404"'), ['A'])
  assert.deepEqual(await keys('owner = ' + smoke.ivan + ' AND attr.user = "' + smoke.anna + '"'), ['A'])
  assert.deepEqual(await keys('owner IS EMPTY'), ['B', 'C', 'D'])
  assert.deepEqual(await keys('linked = ' + b.id), ['A', 'C'])
  assert.deepEqual(await keys('linked IN ("' + a.id + '",' + b.id + ')'), ['A', 'B', 'C'])
  assert.deepEqual(await keys('linked != ' + a.id), ['A', 'C'])
  assert.deepEqual(await keys('NOT linked = ' + b.id), ['B'])
  assert.deepEqual(await keys('linked IS EMPTY'), ['D'])
  assert.deepEqual(await keys('attr.related = ' + b.id), ['C'])
  assert.deepEqual(await keys('attr.secret = "only agent"'), ['A'])
  assert.deepEqual(await keys('attr.secret = "x\' OR TRUE --"'), [])
  assert.deepEqual(await keys('NOT (linked = ' + c.id + ' OR attr.encrypted = true)'), [])
  const all = 'type IN ("Laptop","Screen")'
  const first = await call<Page>(f.viewer, endpoint, build(all, { limit: 2 }))
  assert.equal(JSON.stringify(first).includes('only agent'), false)
  const cursor = first.next_cursor!
  assert.ok(cursor)
  const second = await call<Page>(f.viewer, endpoint, build(all, { limit: 2, cursor }))
  assert.deepEqual(
    second.data.map((r) => r.asset_key),
    ['C', 'D'],
  )
  assert.equal(second.has_more, false)
  await call(f.viewer, endpoint, build('status = "AVAILABLE"', { limit: 2, cursor }), 409)
  await call(f.admin, endpoint, build(all, { limit: 2, cursor }), 409)
  for (const query of [
    'attr.secret IS EMPTY',
    'attr.something IS EMPTY',
    'attr.ram_gb >= "16"',
    'status = "INVALID"',
    'type="alien"',
    'linked=' + randomUUID(),
    'attr.purchased >= 2023-02-29',
    'attr.model = "C"',
    'owner != "invalid"',
    'attr.encrypted > false',
    'attr.user IS NOT EMPTY',
  ])
    await call(f.viewer, endpoint, build(query), 422)
  await call(f.agent, endpoint, forSchema(randomUUID())(all), 404)
})
test('S3-03: a hidden edge and OBJECT field match missing, never negative comparison or reference enumeration', async (t) => {
  const f = await assetFixture(t)
  const p = await call<ProjectDetail>(
    f.admin,
    '/projects',
    post({ key: 'SAFE', name: 'Отдельный проект', kind: 'SERVICE', template: 'SERVICE' }),
    201,
  )
  await call(
    f.admin,
    '/projects/' + p.id + '/permission-scheme',
    put({
      bindings: [],
      grants: [{ subject: { user_id: smoke.anna }, effect: 'ALLOW', action: 'asset.write' }],
    }),
  )
  const hidden = await f.run(smoke.anna, (tx, actor) => saveAssetSchema(tx, actor, assetDefinition(p.id)))
  const a = await f.run(smoke.anna, (tx, actor) =>
    saveAsset(tx, actor, { ...f.body('PRIVATE'), type_id: hidden.types[0]!.id }),
  )
  const input = f.body('A')
  input.attributes.related = a.id
  const b = await f.run(smoke.anna, (tx, actor) => saveAsset(tx, actor, input))
  const build = forSchema(f.schema.id)
  for (const key of ['linked', 'attr.related']) {
    const user = await call<Page>(f.agent, endpoint, build(key + ' IS EMPTY'))
    assert.deepEqual(
      user.data.map((i) => i.id),
      [b.id],
    )
    assert.equal(JSON.stringify(user).includes(a.id), false)
    assert.deepEqual((await call<Page>(f.agent, endpoint, build(key + ' != ' + b.id))).data, [])
    const code = await call<{ errors: unknown }>(f.agent, endpoint, build(key + ' = ' + a.id), 422)
    const unknown = await call<{ errors: unknown }>(f.agent, endpoint, build(key + ' = ' + randomUUID()), 422)
    assert.deepEqual(code.errors, unknown.errors)
    assert.equal((await call<Page>(f.admin, endpoint, build(key + ' = ' + a.id))).data[0]!.id, b.id)
  }
  await call(f.agent, endpoint, forSchema(hidden.id)('type = "Laptop"'), 404)
})
