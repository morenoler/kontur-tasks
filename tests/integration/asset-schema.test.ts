import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { assetFixture } from '../fixtures/assets.js'
import { smoke } from '../fixtures/api.js'
import { seedSmoke } from '../../packages/db/src/seed.js'
import { temporaryDatabase } from '../fixtures/database.js'
import { installThrough } from '../fixtures/upgrade.js'
import { withTenant } from '../../packages/db/src/index.js'
import { saveAssetSchema } from '../../packages/domain/src/asset-schema.js'
import { getAssetSchema, requireAssetSchema } from '../../packages/domain/src/asset-access.js'
import { saveAsset, getAsset } from '../../packages/domain/src/assets.js'
import { linkAssets } from '../../packages/domain/src/asset-links.js'
import { updateFeatures } from '../../packages/domain/src/features.js'
import type { AssetSchemaInput } from '../../packages/contracts/src/assets.js'

test('S3-01 · публикация схемы конфиденциальных полей не раскрывает прежние значения и не разрешает обход явного запрета на запись', async (t) => {
  const f = await assetFixture(t)
  const value = 'Внутренняя цена'
  const item = await f.run(smoke.anna, (tx, actor) =>
    saveAsset(tx, actor, { ...f.body('A'), attributes: { serial_number: 'SN', secret: value } }),
  )
  const read = (id: string) => f.run(id, (tx, actor) => getAsset(tx, actor, item.id))
  assert.ok(JSON.stringify(await read(smoke.ivan)).includes(value))
  const field = f.definition.types[0]!.attributes.find((row) => row.key === 'secret')!
  field.restricted = false
  const update = (version: number) =>
    f.run(smoke.anna, (tx, actor) => saveAssetSchema(tx, actor, f.definition, f.schema.id, version))
  await f.permit([smoke.ivan], 2)
  const metadata = await f.run(smoke.anna, (tx, actor) => getAssetSchema(tx, actor, f.schema.id))
  assert.equal(metadata.can_manage, true)
  assert.equal(metadata.can_write, false)
  assert.ok(metadata.types[0]!.attributes.some((a) => a.key === 'secret'))
  const safe = await f.run(smoke.anna, (tx, actor) => requireAssetSchema(tx, actor, f.schema.id))
  assert.equal(
    safe.types[0]!.attributes.some((a) => a.key === 'secret'),
    false,
  )
  assert.equal(JSON.stringify(await read(smoke.anna)).includes(value), false)
  await assert.rejects(update(1), { code: 'FORBIDDEN' })
  await assert.rejects(
    f.run(smoke.anna, (tx, actor) => saveAsset(tx, actor, { attributes: { secret: null } }, item.id, 1)),
    { code: 'FORBIDDEN' },
  )
  await f.permit([smoke.anna, smoke.ivan], 3)
  const publicSchema = await update(1)
  assert.equal(publicSchema.version, 2)
  const accessible = await read(smoke.owner)
  assert.equal(accessible.attributes.secret, value)
  assert.equal(JSON.stringify(accessible.history).includes(value), false)
  field.restricted = true
  await update(2)
  assert.equal(JSON.stringify(await read(smoke.owner)).includes(value), false)
})

test('S3-01 · смена уникальности перестраивает индекс в одной транзакции, несовместимая схема сохраняет данные', async (t) => {
  const f = await assetFixture(t)
  const type = f.definition.types[0]!
  const register = (serial_number: string) =>
    f.run(smoke.anna, (tx, ctx) =>
      saveAsset(tx, ctx, { ...f.body(serial_number), attributes: { serial_number, ram_gb: 16, model: 'A' } }),
    )
  const one = await register('ONE'),
    two = await register('TWO')
  const ram = type.attributes.find((a) => a.key === 'ram_gb')!
  ram.is_unique = true
  const publish = (version = 1) =>
    f.run(smoke.anna, (tx, ctx) => saveAssetSchema(tx, ctx, f.definition, f.schema.id, version))
  await assert.rejects(publish(), { code: 'CONFLICT' })
  await f.run(smoke.ivan, (tx, ctx) => saveAsset(tx, ctx, { attributes: { ram_gb: 32 } }, two.id, 1))
  const result = await publish()
  assert.equal(result.version, 2)
  assert.equal(result.types[0]!.id, f.laptop.id)
  await assert.rejects(register('THREE'), { code: 'CONFLICT' })
  ram.is_unique = false
  await publish(2)
  await register('THREE')
  await assert.rejects(publish(1), { code: 'STALE_VERSION' })
  await f.run(smoke.ivan, (tx, actor) =>
    linkAssets(tx, actor, one.id, { target_id: two.id, kind: 'USES' }, 1),
  )
  const incompatible = (patch: (data: AssetSchemaInput) => void) => {
    const data = structuredClone(f.definition)
    patch(data)
    return assert.rejects(
      f.run(smoke.anna, (tx, ctx) => saveAssetSchema(tx, ctx, data, f.schema.id, 3)),
      { code: 'CONFLICT' },
    )
  }
  await incompatible((d) => {
    d.link_kinds = ['OTHER']
  })
  await incompatible((d) => {
    d.types = d.types.slice(1)
  })
  await incompatible((d) => {
    d.types[0]!.statuses = ['REPAIR']
  })
  await incompatible((d) => {
    d.types[0]!.attributes.find((a) => a.key === 'model')!.options = ['B']
  })
  await incompatible((d) => {
    d.types[0]!.attributes.find((a) => a.key === 'user')!.required = true
  })
  await incompatible((d) => {
    d.types[0]!.attributes.find((a) => a.key === 'ram_gb')!.kind = 'TEXT'
  })
  await incompatible((d) => {
    d.types[0]!.attributes = []
  })
  type.attributes = type.attributes.filter((a) => a.key !== 'user')
  f.definition.types = [type]
  assert.equal((await publish(3)).types.length, 1)
})

test('S3-01 · ошибка схемы, чужой администратор и повтор ключа получают проверяемые ошибки', async (t) => {
  const f = await assetFixture(t)
  const bad = (patch: (data: AssetSchemaInput) => void) => {
    const data = structuredClone(f.definition)
    patch(data)
    return assert.rejects(
      f.run(smoke.anna, (tx, ctx) => saveAssetSchema(tx, ctx, data, f.schema.id, 1)),
      { code: 'VALIDATION_ERROR' },
    )
  }
  await bad((d) => {
    d.types = []
  })
  await bad((d) => {
    d.link_kinds = ['USES', 'USES']
  })
  await bad((d) => {
    d.types[0]!.statuses = ['ASSIGNED']
  })
  await bad((d) => {
    d.types[0]!.attributes[0]!.is_unique = false
  })
  await bad((d) => {
    d.types[0]!.attributes[1]!.options = ['wrong']
  })
  await assert.rejects(
    f.run(smoke.anna, (tx, ctx) => saveAssetSchema(tx, ctx, f.definition)),
    { code: 'CONFLICT' },
  )
  await assert.rejects(
    f.run(smoke.ivan, (tx, ctx) => saveAssetSchema(tx, ctx, f.definition)),
    { code: 'FORBIDDEN' },
  )
  await assert.rejects(
    f.run(smoke.ivan, (tx, ctx) => getAssetSchema(tx, ctx, randomUUID())),
    { code: 'NOT_FOUND' },
  )
  await assert.rejects(
    f.run(smoke.ivan, (tx, ctx) => requireAssetSchema(tx, ctx, randomUUID())),
    { code: 'NOT_FOUND' },
  )
  const stored = await f.register('ABC')
  await f.run(smoke.anna, (tx, ctx) => updateFeatures(tx, ctx, { profile: 'CORE' }, 1))
  await assert.rejects(
    f.run(smoke.anna, (tx, ctx) => getAsset(tx, ctx, stored.id)),
    { code: 'FEATURE_DISABLED' },
  )
})

test('S3-01 · обновление включает модуль только явным стандартным SCALE и сохраняет CUSTOM', async (t) => {
  const f = await temporaryDatabase(false)
  t.after(f.close)
  await installThrough(f, '065_ops_changes.sql')
  await seedSmoke(f.db, f.config, randomUUID())
  for (const [tenant_id, profile] of [
    [smoke.north, 'SCALE'],
    [smoke.south, 'CUSTOM'],
  ] as const) {
    await withTenant(f.db, tenant_id, (tx) =>
      tx
        .insertInto('tenant_features')
        .values({ tenant_id, profile, version: 3, modules: ['FILES'] })
        .execute(),
    )
  }
  await installThrough(f, '066_assets.sql')
  const read = (tenant_id: string) =>
    withTenant(f.db, tenant_id, (tx) =>
      tx.selectFrom('tenant_features').select(['version', 'modules']).executeTakeFirstOrThrow(),
    )
  assert.deepEqual(await read(smoke.north), { version: '4', modules: ['FILES', 'ASSETS'] })
  assert.deepEqual(await read(smoke.south), { version: '3', modules: ['FILES'] })
})

test('S3-01 · смена типа очищенного поля не переводит старые строки истории в ссылки', async (t) => {
  const f = await assetFixture(t)
  const value = 'Архивная строка'
  const asset = await f.run(smoke.anna, (tx, actor) =>
    saveAsset(tx, actor, { ...f.body('A'), attributes: { serial_number: 'SN', secret: value } }),
  )
  const read = () => f.run(smoke.anna, (tx, actor) => getAsset(tx, actor, asset.id))
  const prior = f.laptop.attributes.find((field) => field.key === 'secret')!
  const changed = f.definition.types[0]!.attributes.find((field) => field.key === prior.key)!
  const publish = () => f.run(smoke.anna, (tx, ctx) => saveAssetSchema(tx, ctx, f.definition, f.schema.id, 1))
  changed.kind = 'OBJECT'
  await assert.rejects(publish(), { code: 'CONFLICT' })
  await f.run(smoke.anna, (tx, ctx) => saveAsset(tx, ctx, { attributes: { secret: null } }, asset.id, 1))
  assert.ok(JSON.stringify((await read()).history).includes(value))
  const schema = await publish()
  const replacement = schema.types
    .find((type) => type.id === f.laptop.id)!
    .attributes.find((field) => field.key === prior.key)!
  assert.notEqual(replacement.id, prior.id)
  assert.equal(JSON.stringify((await read()).history).includes(value), false)
})
