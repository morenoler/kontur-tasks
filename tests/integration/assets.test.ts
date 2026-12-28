import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assetFixture } from '../fixtures/assets.js'
import { smoke } from '../fixtures/api.js'
import { getAsset, previewAsset, saveAsset } from '../../packages/domain/src/assets.js'

test('S3-01 · семь типов данных и нормализованные уникальные значения применяются атомарно', async (t) => {
  const f = await assetFixture(t)
  const peer = await f.register('IT-1', 'a-01')
  assert.equal(peer.attributes.serial_number, 'A01')
  const source = f.body('IT-2', ' ＳN–４ 2 ')
  source.owner_id = smoke.ivan
  source.attributes = {
    ...source.attributes,
    ram_gb: 16,
    purchased: '2026-03-16',
    encrypted: false,
    model: 'A',
    user: smoke.ivan,
    related: peer.id,
    secret: 'Внутреннее',
  }
  const proposed = await f.run(smoke.anna, (tx, actor) => previewAsset(tx, actor, source))
  assert.equal(proposed.attributes.serial_number, 'SN42')
  const item = await f.run(smoke.anna, (tx, actor) => saveAsset(tx, actor, source))
  assert.equal(item.owner_name, 'Иван')
  assert.deepEqual(item.attributes, proposed.attributes)
  const readable = await f.run(smoke.owner, (tx, actor) => getAsset(tx, actor, item.id))
  assert.equal(readable.can_write, false)
  assert.equal(JSON.stringify(readable).includes('Внутреннее'), false)
  assert.equal(readable.attributes.encrypted, false)
  await assert.rejects(f.register('IT-3', 'sn42'), { code: 'CONFLICT' })
  await assert.rejects(f.register('it-2', 'other'), { code: 'CONFLICT' })
  const saved = await f.run(smoke.ivan, (tx, actor) =>
    saveAsset(tx, actor, { attributes: { ram_gb: 32, encrypted: null } }, item.id, 1),
  )
  assert.equal(saved.version, 2)
  assert.equal(saved.attributes.ram_gb, 32)
  assert.equal(saved.attributes.encrypted, undefined)
  assert.equal(saved.attributes.secret, 'Внутреннее')
})

test('S3-01 · проверка типов, обязательных значений и недопустимых ссылок сохраняет прежнюю версию', async (t) => {
  const f = await assetFixture(t)
  const item = await f.register('Оборудование')
  const change = (input: Parameters<typeof saveAsset>[2], version = 1) =>
    f.run(smoke.anna, (tx, ctx) => saveAsset(tx, ctx, input, item.id, version))
  const invalid: Record<string, string | number | boolean | null>[] = [
    { serial_number: null },
    { serial_number: '- – - ' },
    { serial_number: 'ф'.repeat(600) },
    { serial_number: true },
    { ram_gb: '32' },
    { encrypted: 'true' },
    { purchased: 4 },
    { purchased: '2026-02-29' },
    { model: 'C' },
    { user: 'unknown' },
    { user: f.customer_id },
    { related: item.id },
    { related: f.customer_id },
    { unknown: 1 },
  ]
  for (const attributes of invalid) {
    await assert.rejects(change({ attributes }), { code: 'VALIDATION_ERROR' })
  }
  for (const body of [
    { status: 'UNKNOWN' },
    { asset_key: '   ' },
    { owner_id: f.customer_id },
    { type_id: f.customer_id },
    {},
  ]) {
    await assert.rejects(change(body), { code: 'VALIDATION_ERROR' })
  }
  await assert.rejects(change({ status: 'REPAIR' }, 2), { code: 'STALE_VERSION' })
  const same = await change({ attributes: { serial_number: '  оборудование  ' } })
  assert.equal(same.version, 1)
  assert.equal(same.history.data.length, 1)
  const serial = await change({ attributes: { serial_number: 'замена' } })
  assert.equal(serial.attributes.serial_number, 'ЗАМЕНА')
  const copied = await f.register('Ещё', 'оборудование')
  assert.equal(copied.attributes.serial_number, 'ОБОРУДОВАНИЕ')
  const screen = f.schema.types.find((t) => t.key === 'Screen')!
  await assert.rejects(change({ type_id: screen.id }, 2), { code: 'VALIDATION_ERROR' })
  const moved = await change({ type_id: screen.id, attributes: { serial_number: 'Оборудование' } }, 2)
  assert.equal(moved.type_id, screen.id)
  assert.equal(moved.version, 3)
})

test('S3-01 · при гонке за серийный номер индекс сохраняет один актив и одну запись истории', async (t) => {
  const f = await assetFixture(t)
  const results = await Promise.allSettled([f.register('A', 's–n 4'), f.register('B', 'ＳＮ４')])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const failed = results.find((r) => r.status === 'rejected')
  assert.equal(failed?.reason.code, 'CONFLICT')
  assert.equal((await f.run(smoke.anna, (tx) => tx.selectFrom('assets').select('id').execute())).length, 1)
  assert.equal(
    (await f.run(smoke.anna, (tx) => tx.selectFrom('asset_history').select('id').execute())).length,
    1,
  )
})

test('S3-01 · отзыв прав участника скрывает значения USER и владельца во всех исторических строках и защищает от удаления', async (t) => {
  const f = await assetFixture(t)
  const item = await f.run(smoke.anna, (tx, ctx) =>
    saveAsset(tx, ctx, {
      ...f.body('L'),
      owner_id: smoke.ivan,
      attributes: { serial_number: 'SN', user: smoke.ivan },
    }),
  )
  const ownerOnly = await f.run(smoke.anna, (tx, ctx) =>
    saveAsset(tx, ctx, { ...f.body('O'), owner_id: smoke.ivan }),
  )
  const previewOwner = () =>
    f.run(smoke.anna, (tx, ctx) => previewAsset(tx, ctx, { status: 'REPAIR' }, ownerOnly.id, 1))
  assert.equal((await previewOwner()).owner_id, smoke.ivan)
  const project = await f.admin.send('/projects/' + f.project_id)
  const changed = await f.admin.send('/projects/' + f.project_id + '/members', {
    method: 'PUT',
    version: project.json().version,
    body: {
      members: [
        { user_id: smoke.anna, role: 'project_admin' },
        { user_id: smoke.owner, role: 'viewer' },
      ],
    },
  })
  assert.equal(changed.statusCode, 200, changed.body)
  await assert.rejects(previewOwner(), { code: 'VALIDATION_ERROR' })
  const safe = await f.run(smoke.anna, (tx, ctx) => getAsset(tx, ctx, item.id))
  assert.equal(safe.owner_id, null)
  assert.equal(safe.attributes.user, undefined)
  assert.equal(JSON.stringify(safe).includes(smoke.ivan), false)
  await assert.rejects(
    f.run(smoke.anna, (tx, ctx) => saveAsset(tx, ctx, { owner_id: null }, item.id, 1)),
    { code: 'VALIDATION_ERROR' },
  )
  await assert.rejects(
    f.run(smoke.anna, (tx, ctx) => previewAsset(tx, ctx, { status: 'REPAIR' }, item.id, 1)),
    { code: 'VALIDATION_ERROR' },
  )
  await assert.rejects(
    f.run(smoke.anna, (tx, ctx) => saveAsset(tx, ctx, { attributes: { user: null } }, item.id, 1)),
    { code: 'VALIDATION_ERROR' },
  )
  await f.run(smoke.anna, (tx, ctx) => saveAsset(tx, ctx, { status: 'REPAIR' }, item.id, 1))
  const stored = await f.run(smoke.anna, (tx) =>
    tx
      .selectFrom('assets')
      .select(['owner_id', 'attributes'])
      .where('id', '=', item.id)
      .executeTakeFirstOrThrow(),
  )
  assert.equal(stored.owner_id, smoke.ivan)
  assert.equal(stored.attributes.user, smoke.ivan)
})
