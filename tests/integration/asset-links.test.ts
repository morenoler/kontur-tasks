import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { smoke } from '../fixtures/api.js'
import { assetFixture, assetDefinition } from '../fixtures/assets.js'
import { send, post, put } from '../fixtures/service-sla.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import type { AssetDirection } from '../../packages/contracts/src/assets.js'
import { getAsset, previewAsset, saveAsset } from '../../packages/domain/src/assets.js'
import { saveAssetSchema } from '../../packages/domain/src/asset-schema.js'
import { listAssetLinks, linkAssets, unlinkAssets } from '../../packages/domain/src/asset-links.js'

test('S3-01 · граф раскрывает ровно один уровень, объединяет обратные и прямые связи, поддерживает курсор и производные рёбра', async (t) => {
  const f = await assetFixture(t)
  const a = await f.register('A'),
    b = await f.register('B'),
    c = await f.register('C'),
    d = await f.register('D')
  const add = (source: string, target_id: string, version = 1, kind = 'USES') =>
    f.run(smoke.anna, (tx, actor) => linkAssets(tx, actor, source, { target_id, kind }, version))
  const view = (direction?: AssetDirection, limit = 20, cursor?: string) =>
    f.run(smoke.ivan, (tx, actor) =>
      listAssetLinks(tx, actor, f.config.SESSION_SECRET, a.id, { direction, limit, cursor }),
    )
  await add(a.id, b.id)
  await add(a.id, b.id, 2, 'DEPENDS')
  await add(b.id, a.id)
  await add(c.id, a.id)
  await add(d.id, c.id)
  await assert.rejects(add(a.id, a.id, 3), { code: 'VALIDATION_ERROR' })
  await assert.rejects(add(a.id, b.id, 3), { code: 'CONFLICT' })
  await assert.rejects(add(a.id, b.id, 3, 'WRONG'), { code: 'VALIDATION_ERROR' })
  await assert.rejects(add(a.id, randomUUID(), 3), { code: 'NOT_FOUND' })
  await f.run(smoke.anna, (tx, actor) => saveAsset(tx, actor, { attributes: { related: b.id } }, a.id, 3))
  const all = await view()
  assert.deepEqual(new Set(all.data.map((group) => group.asset.id)), new Set([b.id, c.id]))
  assert.equal(all.data.find((group) => group.asset.id === b.id)?.edges.length, 4)
  assert.equal(JSON.stringify(all).includes(d.id), false)
  assert.equal((await view('IN')).data.length, 2)
  const out = await view('OUT')
  assert.equal(out.data.length, 1)
  const edges = out.data[0]!.edges
  assert.equal(edges.length, 3)
  const first = await view('BOTH', 1)
  assert.equal(first.has_more, true)
  const last = await view('BOTH', 1, first.next_cursor!)
  assert.equal(last.has_more, false)
  assert.notEqual(first.data[0]!.asset.id, last.data[0]!.asset.id)
  const remove = (id: string) => f.run(smoke.anna, (tx, actor) => unlinkAssets(tx, actor, a.id, id, 4))
  await assert.rejects(remove(edges.find((e) => e.managed)!.id), { code: 'CONFLICT' })
  await assert.rejects(remove(randomUUID()), { code: 'NOT_FOUND' })
  await remove(edges.find((e) => !e.managed)!.id)
  await assert.rejects(view('BOTH', 1, first.next_cursor!), { code: 'CURSOR_INVALID' })
  const updated = await f.run(smoke.ivan, (tx, actor) =>
    saveAsset(tx, actor, { attributes: { related: null } }, a.id, 5),
  )
  assert.equal(updated.version, 6)
  assert.equal((await view('OUT')).data[0]!.edges.length, 1)
})

test('S3-01 · сквозная проверка недоступного соседнего проекта в графе, поле OBJECT, истории и предпросмотре', async (t) => {
  const f = await assetFixture(t)
  const project = await send<ProjectDetail>(
    f.admin,
    '/projects',
    post({ key: 'SAFE', name: 'Закрытый проект', kind: 'SERVICE', template: 'SERVICE' }),
    201,
  )
  await send(
    f.admin,
    '/projects/' + project.id + '/permission-scheme',
    put(
      {
        bindings: [],
        grants: [{ subject: { user_id: smoke.anna }, effect: 'ALLOW', action: 'asset.write' }],
      },
      1,
    ),
  )
  const hidden = await f.run(smoke.anna, (tx, actor) =>
    saveAssetSchema(tx, actor, assetDefinition(project.id)),
  )
  const b = await f.run(smoke.anna, (tx, actor) =>
    saveAsset(tx, actor, { ...f.body('PRIVATE-1'), type_id: hidden.types[0]!.id }),
  )
  const input = f.body('A')
  input.attributes.related = b.id
  const a = await f.run(smoke.anna, (tx, actor) => saveAsset(tx, actor, input))
  await f.run(smoke.anna, (tx, actor) => linkAssets(tx, actor, b.id, { target_id: a.id, kind: 'USES' }, 1))
  const read = (userId: string) => f.run(userId, (tx, actor) => getAsset(tx, actor, a.id))
  const graph = (userId: string) =>
    f.run(userId, (tx, actor) => listAssetLinks(tx, actor, f.config.SESSION_SECRET, a.id, {}))
  assert.equal((await read(smoke.anna)).attributes.related, b.id)
  assert.equal((await graph(smoke.anna)).data[0]!.edges.length, 2)
  assert.equal(JSON.stringify(await read(smoke.ivan)).includes(b.id), false)
  assert.deepEqual((await graph(smoke.ivan)).data, [])
  await assert.rejects(
    f.run(smoke.ivan, (tx, actor) => getAsset(tx, actor, b.id)),
    { code: 'NOT_FOUND' },
  )
  await assert.rejects(
    f.run(smoke.ivan, (tx, actor) => previewAsset(tx, actor, { status: 'REPAIR' }, a.id, 1)),
    { code: 'VALIDATION_ERROR' },
  )
  await assert.rejects(
    f.run(smoke.ivan, (tx, actor) => saveAsset(tx, actor, { attributes: { related: null } }, a.id, 1)),
    { code: 'VALIDATION_ERROR' },
  )
  const edited = await f.run(smoke.ivan, (tx, actor) =>
    saveAsset(tx, actor, { attributes: { ram_gb: 32 } }, a.id, 1),
  )
  assert.equal(edited.attributes.related, undefined)
  assert.equal((await read(smoke.anna)).attributes.related, b.id)
})

test('S3-01 · закрытый атрибут ссылки не выдаётся в обратном направлении и после расширения прав остаётся под контролем схемы', async (t) => {
  const f = await assetFixture(t)
  const field = f.definition.types[0]!.attributes.find((row) => row.key === 'related')!
  field.restricted = true
  await f.run(smoke.anna, (tx, actor) => saveAssetSchema(tx, actor, f.definition, f.schema.id, 1))
  const b = await f.register('B')
  const a = f.body('A')
  a.attributes.related = b.id
  const linked = await f.run(smoke.anna, (tx, actor) => saveAsset(tx, actor, a))
  const visible = () =>
    f.run(smoke.owner, (tx, actor) => listAssetLinks(tx, actor, f.config.SESSION_SECRET, b.id, {}))
  assert.deepEqual((await visible()).data, [])
  await f.permit([smoke.anna, smoke.ivan, smoke.owner], 2)
  assert.equal((await visible()).data[0]?.asset.id, linked.id)
  await f.permit([smoke.anna, smoke.ivan], 3)
  assert.deepEqual((await visible()).data, [])
})
