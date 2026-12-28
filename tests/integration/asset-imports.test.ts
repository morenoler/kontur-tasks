import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { unzipSync, strFromU8 } from 'fflate'
import type {
  AssetSource,
  AssetExport,
  AssetImport,
  AssetPlan,
  AssetReceipt,
  AssetTransferOptions,
} from '../../packages/contracts/src/asset-imports.js'
import type { Asset } from '../../packages/contracts/src/assets.js'
import type { Accepted, Job } from '../../packages/contracts/src/jobs.js'
import type { BatchPage } from '../../packages/contracts/src/batches.js'
import type { Token } from '../../packages/contracts/src/integrations.js'
import { runJobBatch } from '../../apps/worker/src/jobs.js'
import { smoke, type Browser } from '../fixtures/api.js'
import { assetFixture } from '../fixtures/assets.js'
import { post, patch, put, call } from '../fixtures/service-wire.js'

const base = '/assets',
  sources = base + '/sources',
  imports = base + '/imports',
  transfers = base + '/transfers',
  snapshots = base + '/snapshots',
  bulk = base + '/bulk',
  exportsUrl = base + '/exports'
type Page<T> = { data: T[]; next_cursor: string | null }
const preview = (row: AssetReceipt) => transfers + '/' + row.id
const execute = (row: AssetReceipt) => '/batches/' + row.id + '/execute'
const confirm = (row: AssetReceipt) => post({ confirm: true }, row.version)
const jobPath = (row: Accepted) => '/jobs/' + row.job_id

async function setup(t: TestContext) {
  const f = await assetFixture(t)
  const { admin, db, schema, laptop } = f
  const schema_id = schema.id
  const query = '?schema_id=' + schema_id
  async function grants(ids: string[], version = 1) {
    return call(
      admin,
      '/organization/grants',
      put(
        { grants: ids.map((user_id) => ({ action: 'bulk.use', effect: 'ALLOW', subject: { user_id } })) },
        version,
      ),
    )
  }
  await grants([smoke.anna])
  const createSource = (name: string) => call<AssetSource>(admin, sources, post({ name, schema_id }), 201)
  const source = await createSource('Инвентаризация')
  const template: AssetImport = {
    schema_id,
    source_id: source.id,
    type_id: laptop.id,
    format: 'CSV',
    delimiter: ';',
    content: 'Код;Серия;ОЗУ;Комментарий\nPC-01; ab - 01;16384;A\nPC-02;CD02;8192;B',
    mapping: {
      external_id: 'Код',
      attributes: {
        serial_number: { column: 'Серия' },
        ram_gb: { column: 'ОЗУ', unit: { from: 'MiB', to: 'GiB' } },
      },
    },
  }
  const submit = (data: Partial<AssetImport> = {}) =>
    call<AssetReceipt>(admin, imports, post({ ...template, ...data }))
  const get = (row: AssetReceipt, extra = '') => call<AssetPlan>(admin, preview(row) + extra)
  const accept = (row: AssetReceipt) => call<Accepted>(admin, execute(row), confirm(row), 202)
  const tick = (steps = 25) => runJobBatch(db, { tenantId: smoke.north, steps })
  const finish = async (row: AssetReceipt, state: Job['state'] = 'SUCCEEDED') => {
    const job = await accept(row)
    await tick()
    const result = await call<Job>(admin, jobPath(job))
    assert.equal(result.state, state, JSON.stringify(result))
    return get(row)
  }
  const assets = () =>
    f.run(smoke.anna, (tx) => tx.selectFrom('assets').selectAll().orderBy('asset_key').execute())
  const bindings = () =>
    f.run(smoke.anna, (tx) => tx.selectFrom('asset_source_keys').selectAll().orderBy('external_id').execute())
  return {
    ...f,
    schema_id,
    query,
    grants,
    createSource,
    source,
    template,
    submit,
    get,
    accept,
    tick,
    finish,
    assets,
    bindings,
  }
}

test('AC-S3-02: CSV and JSON snapshots match by source, preserve missing devices and repeat without writes', async (t) => {
  const { admin, agent, query, schema_id, source, template, submit, get, finish, assets, bindings } =
    await setup(t)
  const options = await call<AssetTransferOptions>(admin, base + '/transfer-options' + query)
  assert.ok(
    options.can_import && options.can_export && options.can_token && options.columns.includes('attr.secret'),
  )
  const limited = await call<AssetTransferOptions>(agent, base + '/transfer-options' + query)
  assert.ok(!limited.can_import && !limited.can_export && !limited.can_token)
  assert.deepEqual((await call<Page<AssetSource>>(admin, sources + query)).data, [source])
  await call(admin, sources, post({ name: source.name.toUpperCase(), schema_id }), 409)
  await call(agent, sources + query, {}, 403)
  const start = post(template)
  const plan = await call<AssetReceipt>(admin, imports, start)
  assert.deepEqual(await call(admin, imports, start), plan)
  assert.equal(plan.create, 2)
  assert.deepEqual(await assets(), [])
  const first = await get(plan, '?limit=1')
  assert.deepEqual(first.unmapped, ['Комментарий'])
  assert.deepEqual(first.data[0]?.preview?.after?.attributes, { serial_number: 'AB01', ram_gb: 16 })
  assert.equal(first.data[0]?.preview?.match, 'NONE')
  assert.ok(first.data[0]?.preview?.normalized.some((v) => v.field === 'ram_gb' && v.output === '16 GiB'))
  const next = await get(plan, '?limit=1&cursor=' + encodeURIComponent(first.next_cursor!))
  assert.equal(next.data[0]?.preview?.after?.asset_key, 'PC-02')
  const generic = await call<BatchPage>(admin, '/batches/' + plan.id)
  assert.ok(generic.data.every((row) => !row.preview))
  await call(agent, preview(plan), {}, 404)
  await call(admin, execute(plan), post({ confirm: false }, plan.version), 422)
  await call(admin, execute(plan), post({ confirm: true }, plan.version + 1), 412)
  const done = await finish(plan)
  assert.equal(done.succeeded, 2)
  assert.ok(done.data.every((v) => v.state === 'SUCCEEDED' && !v.preview))
  assert.equal((await call<Accepted>(admin, execute(plan), confirm(plan), 202)).job_id, done.job_id)
  const before = await assets(),
    links = await bindings()
  assert.equal(links.length, 2)
  const same = await submit()
  assert.equal(same.unchanged, 2)
  assert.equal(same.pending, 0)
  assert.equal(same.create + same.update + same.link, 0)
  await call(admin, execute(same), confirm(same), 409)
  assert.deepEqual(await assets(), before)
  assert.deepEqual(await bindings(), links)
  const incoming = await submit({
    format: 'JSON',
    content: JSON.stringify([{ Код: 'PC-01', Серия: 'ＡＢ ０１', ОЗУ: 32768 }]),
  })
  const change = (await get(incoming)).data[0]!
  assert.equal(change.preview?.match, 'EXTERNAL_ID')
  assert.equal(change.preview?.before?.attributes.ram_gb, 16)
  assert.equal(change.preview?.after?.attributes.ram_gb, 32)
  assert.equal(change.expected_version, 1)
  await finish(incoming)
  const after = await assets()
  assert.equal(after.length, 2)
  assert.equal(after[0]?.attributes.ram_gb, 32)
  assert.deepEqual(after[1], before[1])
  const latest = await call<Page<AssetReceipt>>(admin, transfers + query + '&limit=1')
  assert.equal(latest.data[0]?.id, incoming.id)
  const older = await call<Page<AssetReceipt>>(
    admin,
    transfers + query + '&limit=1&cursor=' + encodeURIComponent(latest.next_cursor!),
  )
  assert.equal(older.data[0]?.id, same.id)
})

test('AC-S3-02: conflicting source keys, ambiguous serials and concurrent claims are never silently merged', async (t) => {
  const { submit, register, get, finish, bindings, assets, template, createSource } = await setup(t)
  const initial = await register('INV-001', 'SN-10')
  const incoming = (rows: string, extra: Partial<AssetImport> = {}) =>
    submit({
      content: 'Key;Serial\n' + rows,
      mapping: { external_id: 'Key', attributes: { serial_number: { column: 'Serial' } } },
      ...extra,
    })
  const duplicate = await incoming('X;X-1\nY; X 1\nZ;Z-2')
  assert.equal(duplicate.conflicts, 2)
  const check = await get(duplicate)
  assert.deepEqual(
    check.data.map((row) => row.error_code),
    ['SERIAL_CONFLICT', 'SERIAL_CONFLICT', null],
  )
  assert.equal((await finish(duplicate, 'PARTIAL')).succeeded, 1)
  assert.equal((await bindings()).length, 1)
  const match = await incoming('A;SN10')
  assert.equal(match.link, 1)
  const first = (await get(match)).data[0]?.preview
  assert.equal(first?.match, 'SERIAL_NUMBER')
  assert.equal(first?.asset_id, initial.id)
  await finish(match)
  assert.equal(Number((await assets())[0]?.version), initial.version)
  const sameClaim = await incoming('B;SN10')
  assert.equal((await get(sameClaim)).data[0]?.error_code, 'SERIAL_CONFLICT')
  const split = await incoming('A;Z2')
  assert.equal((await get(split)).data[0]?.error_code, 'MATCH_CONFLICT')
  const mismatch = await incoming('A;N9')
  assert.equal((await get(mismatch)).data[0]?.error_code, 'SERIAL_CHANGED')
  const other = await createSource('Поставка оборудования')
  assert.equal((await incoming('Alias;SN10', { source_id: other.id })).link, 1)
  const duplicateKey = await incoming('X;SN9\nY;SN8', {
    content: 'Key;Serial;Name\nX;SN9;ACT\nY;SN8;act',
    mapping: { external_id: 'Key', asset_key: 'Name', attributes: { serial_number: { column: 'Serial' } } },
  })
  assert.equal(duplicateKey.conflicts, 2)
  const raceA = await incoming('new;new-A'),
    raceB = await incoming('new;new-B')
  await finish(raceA)
  const losing = await finish(raceB, 'FAILED')
  assert.equal(losing.data[0]?.error_code, 'CONFLICT')
  assert.equal((await assets()).length, 3)
  const mixed = await submit({ content: template.content + '\nBAD;;500;' })
  assert.equal(mixed.conflicts, 1)
  assert.equal((await get(mixed)).data[2]?.preview?.action, 'CONFLICT')
})

test('S3-04 X2: scoped token can submit a private snapshot only for its source. Revocation blocks pending confirmations and deliveries', async (t) => {
  const { admin, agent, template, source, query, grants, createSource, assets, get, accept, tick } =
    await setup(t)
  const tokenData = {
    name: 'Инвентаризация отдела',
    expires_at: new Date(Date.now() + 3600000).toISOString(),
  }
  async function key(scopes: string[], asset_source_id?: string) {
    const value = await call<Token & { token: string }>(
      admin,
      '/tokens',
      post({ ...tokenData, scopes, asset_source_id }),
      201,
    )
    return {
      value,
      headers: { cookie: undefined, 'x-csrf-token': undefined, authorization: 'Bearer ' + value.token },
    }
  }
  for (const payload of [
    { scopes: ['assets'] },
    { scopes: ['assets', 'read'], asset_source_id: source.id },
    { scopes: ['write'], asset_source_id: source.id },
    { scopes: ['assets'], asset_source_id: source.id, extension_id: randomUUID() },
  ])
    await call(admin, '/tokens', post({ ...tokenData, ...payload }), 422)
  await call(agent, '/tokens', post({ ...tokenData, scopes: ['assets'], asset_source_id: source.id }), 404)
  const other = await createSource('Закупки')
  const write = await key(['write', 'deploy', 'read'])
  const origin = await key(['assets'], source.id)
  assert.equal(origin.value.asset_source_id, source.id)
  const keys = (await call<Page<Token>>(admin, '/tokens')).data
  assert.ok(
    keys.some((row) => row.asset_source_id === source.id) &&
      !JSON.stringify(keys).includes(origin.value.token),
  )
  const upload = { ...post(template), headers: origin.headers }
  await call(admin, snapshots, post(template), 403)
  await call(admin, snapshots, { ...post(template), headers: write.headers }, 403)
  await call(
    admin,
    snapshots,
    { ...post({ ...template, source_id: other.id }), headers: origin.headers },
    403,
  )
  await call(
    admin,
    snapshots,
    { ...post({ ...template, schema_id: randomUUID() }), headers: origin.headers },
    404,
  )
  await call(admin, imports, upload, 403)
  await call(admin, transfers + query, { headers: origin.headers }, 403)
  const received = await call<AssetReceipt>(admin, snapshots, upload)
  assert.ok(received.submitted)
  assert.deepEqual(await call(admin, snapshots, upload), received)
  assert.equal((await get(received)).pending, 2)
  await call(admin, execute(received), { ...confirm(received), headers: origin.headers }, 403)
  assert.deepEqual(await assets(), [])
  const revoked = await admin.send('/tokens/' + origin.value.id, {
    method: 'DELETE',
    version: origin.value.version,
  })
  assert.equal(revoked.statusCode, 204)
  await call(admin, snapshots, upload, 401)
  await call(admin, preview(received), {}, 403)
  await call(admin, execute(received), confirm(received), 403)
  const next = await key(['assets'], source.id)
  const staged = await call<AssetReceipt>(admin, snapshots, { ...post(template), headers: next.headers })
  const job = await accept(staged)
  await tick(1)
  assert.equal((await assets()).length, 1)
  const inactive = await call<AssetSource>(
    admin,
    sources + '/' + source.id,
    patch({ active: false }, source.version),
  )
  assert.equal(inactive.active, false)
  await call(admin, sources + '/' + source.id, patch({ active: true }, source.version), 412)
  await call(admin, '/tokens', post({ ...tokenData, scopes: ['assets'], asset_source_id: source.id }), 403)
  await call(admin, snapshots, { ...post(template), headers: next.headers }, 401)
  await tick()
  assert.equal((await call<Job>(admin, jobPath(job))).state, 'PARTIAL')
  assert.equal((await assets()).length, 1)
  const active = await call<AssetSource>(
    admin,
    sources + '/' + source.id,
    patch({ active: true }, inactive.version),
  )
  assert.ok(active.active)
  await call(admin, snapshots, { ...post(template), headers: next.headers }, 401)
  await grants([], 2)
  await call(admin, '/tokens', post({ ...tokenData, scopes: ['assets'], asset_source_id: source.id }), 403)
})

test('S3-04 W5: bulk selection snapshots versions, rejects expired or hidden plans and isolates failed rows', async (t) => {
  const { admin, agent, viewer, register, schema_id, assets, finish, get, run, accept, tick, permit } =
    await setup(t)
  const first = await register('INV-A'),
    second = await register('INV-B')
  const asset_ids = [first.id, second.id]
  const request = { schema_id, asset_ids, changes: { status: 'REPAIR', attributes: { encrypted: true } } }
  await call(agent, bulk, post(request), 403)
  await call(viewer, bulk, post(request), 403)
  await call(admin, bulk, post({ ...request, asset_ids: [first.id, first.id] }), 422)
  await call(admin, bulk, post({ ...request, asset_ids: [randomUUID()] }), 404)
  const plan = await call<AssetReceipt>(admin, bulk, post(request))
  assert.equal(plan.update, 2)
  const stage = (await get(plan)).data[0]!
  assert.equal(stage.expected_version, 1)
  assert.equal(stage.preview?.before?.status, 'AVAILABLE')
  assert.equal(stage.preview?.after?.status, 'REPAIR')
  await call(admin, base + '/' + first.id, patch({ attributes: { ram_gb: 12 } }, first.version))
  const done = await finish(plan, 'PARTIAL')
  assert.deepEqual(
    done.data.map((v) => v.state),
    ['FAILED', 'SUCCEEDED'],
  )
  assert.equal(done.data[0]?.error_code, 'STALE_VERSION')
  const rows = await assets()
  assert.equal(rows[0]?.status, 'AVAILABLE')
  assert.equal(rows[1]?.attributes.encrypted, true)
  const pending = await call<AssetReceipt>(admin, bulk, post(request))
  assert.equal(pending.unchanged, 1)
  assert.equal((await finish(pending)).succeeded, 1)
  const duplicates = await call<AssetReceipt>(
    admin,
    bulk,
    post({ ...request, changes: { attributes: { serial_number: 'same' } } }),
  )
  assert.equal(duplicates.conflicts, 2)
  const changes = { status: 'AVAILABLE' }
  const expired = await call<AssetReceipt>(admin, bulk, post({ ...request, changes }))
  await run(smoke.anna, (tx) =>
    tx
      .updateTable('batch_plans')
      .set({ expires_at: new Date(0) })
      .where('id', '=', expired.id)
      .execute(),
  )
  await call(admin, execute(expired), confirm(expired), 410)
  assert.ok((await get(expired)).data.every((row) => !row.preview))
  const stop = await call<AssetReceipt>(admin, bulk, post({ ...request, changes }))
  const job = await accept(stop)
  await tick(1)
  const active = await call<Job>(admin, jobPath(job))
  await call(admin, jobPath(job) + '/cancel', post({}, active.version))
  assert.equal((await get(stop)).state, 'CANCELLED')
  const revoked = await call<AssetReceipt>(admin, bulk, post({ ...request, changes }))
  await permit([smoke.ivan], 2)
  await call(admin, execute(revoked), confirm(revoked), 403)
  await call(admin, preview(revoked), {}, 403)
})

test('S3-04 W5: exports use an ordered manifest, current grant, field visibility and spreadsheet-safe file formats', async (t) => {
  const { admin, viewer, agent, query, schema_id, body, register, tick, run } = await setup(t)
  const defaults = body('=1+1', 'AB-12')
  const first = await call<Asset>(
    admin,
    base,
    post({
      ...defaults,
      attributes: { ...defaults.attributes, secret: 'Внутреннее', encrypted: true, ram_gb: 12 },
    }),
    201,
  )
  const second = await register('INV-B')
  const request: AssetExport = {
    schema_id,
    asset_ids: [second.id, first.id],
    format: 'CSV',
    delimiter: ';',
    columns: [
      'asset_key',
      'type',
      'status',
      'owner_id',
      'attr.serial_number',
      'attr.ram_gb',
      'attr.encrypted',
    ],
  }
  const restricted: AssetExport = { ...request, columns: ['attr.secret'] }
  const options = await call<AssetTransferOptions>(viewer, base + '/transfer-options' + query)
  assert.ok(options.can_export && !options.can_import && !options.columns.includes('attr.secret'))
  await call(agent, exportsUrl, post(request), 403)
  await call(viewer, exportsUrl, post(restricted), 403)
  await call(admin, exportsUrl, post({ ...request, asset_ids: [randomUUID()] }), 404)
  const deliver = async (user: Browser, data: AssetExport) => {
    const task = await call<Accepted>(user, exportsUrl, post(data), 202)
    await tick()
    const result = await call<Job>(user, jobPath(task))
    assert.equal(result.state, 'SUCCEEDED')
    assert.ok(result.result_url)
    const file = await user.send(result.result_url)
    assert.equal(file.statusCode, 200)
    assert.match(String(file.headers['cache-control']), /no-store/)
    return { file, url: result.result_url, id: task.job_id }
  }
  const csv = await deliver(viewer, request)
  assert.match(csv.file.body, /"'=/)
  assert.ok(csv.file.body.indexOf('INV-B') < csv.file.body.indexOf('=1+1'))
  assert.ok(!csv.file.body.includes('Внутреннее'))
  await call(admin, csv.url, {}, 404)
  const json = await deliver(admin, { ...restricted, format: 'JSON' })
  assert.deepEqual(json.file.json(), [{ 'attr.secret': null }, { 'attr.secret': 'Внутреннее' }])
  const xml = await deliver(admin, { ...request, format: 'XML' })
  assert.match(xml.file.body, /<assets /)
  assert.ok(xml.file.body.includes('AB12'))
  const xlsx = unzipSync((await deliver(admin, { ...request, format: 'XLSX' })).file.rawPayload)
  assert.match(strFromU8(xlsx['xl/workbook.xml']!), /Assets/)
  const workbook = strFromU8(xlsx['xl/worksheets/sheet1.xml']!)
  assert.ok(workbook.includes('=1+1') && !workbook.includes('<f>'))
  const docx = unzipSync((await deliver(admin, { ...request, format: 'DOCX' })).file.rawPayload)
  assert.ok(strFromU8(docx['word/document.xml']!).includes('INV-B'))
  await run(smoke.anna, (tx) =>
    tx
      .updateTable('jobs')
      .set({ result_expires_at: new Date(0) })
      .where('id', '=', csv.id)
      .execute(),
  )
  await call(viewer, csv.url, {}, 410)
  await call(admin, base + '/' + first.id, patch({ attributes: { secret: 'Новое' } }, first.version))
  await call(admin, json.url, {}, 409)
  const fresh = await deliver(viewer, request)
  await call(
    admin,
    '/projects/' + first.project_id + '/permission-scheme',
    put({ bindings: [], grants: [] }, 2),
  )
  await call(viewer, fresh.url, {}, 403)
})
