import { purgeIssues } from '../../apps/worker/src/deletions.js'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { sql } from 'kysely'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import { privateStore } from '../../packages/adapters/src/objects.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import type { FileScanner } from '../../packages/adapters/src/clamav.js'
import { uploadContent, downloadContent } from '../../packages/domain/src/file-transfer.js'
import { ObjectMismatch } from '../../packages/adapters/src/objects.js'
import { processFiles } from '../../apps/worker/src/files.js'

const project = '/projects/' + smokeProjects.north
const post = (body: unknown, version?: number) => ({
  method: 'POST' as const,
  body,
  key: randomUUID(),
  version,
})
const remove = (version: number) => ({ method: 'DELETE' as const, key: randomUUID(), version })
const bytes = Buffer.from('Конфиденциальное предложение')
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const meta = {
  filename: 'Прайс июнь.txt',
  size_bytes: bytes.length,
  sha256: hash(bytes),
  media_type: 'text/plain',
}
const file = (id: string) => '/attachments/' + id
const content = (id: string) => file(id) + '/content'
const upload = (body = bytes) => ({ method: 'PUT' as const, body, version: 1, key: randomUUID() })
const clean: FileScanner = async () => 'CLEAN'

async function setup(t: TestContext) {
  const f = await apiFixture(t, { objects: true })
  await seedProjects(f.db, f.config)
  const store = privateStore(f.config)
  t.after(() => store.close())
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test'),
    elena = await f.login('elena@north.test')
  const create = async (extra = {}) => {
    const res = await anna.send(
      project + '/issues',
      post({ type_id: smokeProjects.bug, summary: 'Выбор поставщика', ...extra }),
    )
    assert.equal(res.statusCode, 201, res.body)
    return '/issues/' + res.json().id
  }
  const issue = await create(),
    list = issue + '/attachments'
  const reserve = async (extra = {}, path = list) => {
    const request = post({ ...meta, ...extra })
    const res = await anna.send(path, request)
    assert.equal(res.statusCode, 201, res.body)
    assert.equal(res.json().state, 'PENDING')
    assert.ok(Date.parse(res.json().expires_at) > Date.now() + 14 * 60 * 1000)
    assert.deepEqual((await anna.send(path, request)).json(), res.json())
    assert.ok(!res.body.includes('quarantine'))
    return res.json().id as string
  }
  const send = async (id: string, data = bytes) => {
    const res = await anna.send(content(id), upload(data))
    assert.equal(res.statusCode, 204, res.body)
    const completed = await anna.send(file(id) + '/complete', post({}, 1))
    assert.equal(completed.statusCode, 202, completed.body)
    return completed.json().scan_id as string
  }
  const drain = (scan: FileScanner = clean) => processFiles(f.db, store, scan)
  const objects = () =>
    withTenant(f.db, smoke.north, (tx) => tx.selectFrom('attachment_objects').selectAll().execute())
  const retry = () =>
    withTenant(f.db, smoke.north, (tx) =>
      tx
        .updateTable('attachment_objects')
        .set({ next_at: sql<Date>`now()-interval '1 second'` })
        .where('action', 'is not', null)
        .execute(),
    )
  return { ...f, store, anna, ivan, elena, issue, list, create, reserve, send, drain, objects, retry }
}

test('W2-03 Q1-03 AC-W2-03: authenticated one-time upload, ambiguous retry, scan outage and verified private download', async (t) => {
  const { anna, ivan, elena, list, reserve, objects, store, drain, retry, logs } = await setup(t)
  const id = await reserve()
  const status = file(id),
    path = content(id)
  assert.equal((await elena.send(list, post(meta))).statusCode, 403)
  assert.equal((await ivan.send(path, upload())).statusCode, 404)
  assert.equal((await anna.send(path)).statusCode, 409)
  assert.equal((await anna.send(status + '/complete', post({}, 1))).statusCode, 409)
  assert.equal((await anna.send(path, { ...upload(), version: undefined })).statusCode, 428)
  const req = upload()
  const first = await anna.send(path, req)
  assert.equal(first.statusCode, 204, first.body)
  assert.equal((await anna.send(path, req)).statusCode, 204)
  assert.equal((await anna.send(path, { ...req, body: Buffer.from('замена') })).json().code, 'KEY_REUSED')
  assert.equal((await anna.send(path, upload())).statusCode, 409)
  const object = (await objects())[0]!
  assert.ok(object.object_key.startsWith(smoke.north + '/quarantine/'))
  assert.ok(!object.object_key.includes('Прайс'))
  assert.equal(await store.find(object.object_key), object.storage_version)
  const complete = post({}, 1)
  const accepted = await anna.send(status + '/complete', complete)
  assert.equal(accepted.statusCode, 202, accepted.body)
  assert.equal(accepted.json().state, 'SCANNING')
  assert.equal(accepted.json().scan_id, object.id)
  assert.deepEqual((await anna.send(status + '/complete', complete)).json(), accepted.json())
  assert.equal((await anna.send(path)).statusCode, 409)
  assert.equal((await ivan.send(path)).statusCode, 404)
  assert.deepEqual((await ivan.send(list)).json().data, [])
  assert.equal(
    await drain(async () => {
      throw Error('offline')
    }),
    1,
  )
  assert.equal(await drain(), 0)
  assert.equal((await anna.send(status)).json().state, 'SCANNING')
  assert.equal((await anna.send(path)).statusCode, 409)
  await retry()
  let calls = 0
  const scan: FileScanner = async (data) => {
    calls++
    assert.deepEqual(data, bytes)
    return 'CLEAN'
  }
  await Promise.all([drain(scan), drain(scan)])
  assert.equal(calls, 1)
  assert.equal((await anna.send(status)).json().state, 'READY')
  assert.equal((await elena.send(list)).json().data.length, 1)
  const result = await elena.send(path)
  assert.equal(result.statusCode, 200, result.body)
  assert.deepEqual(result.rawPayload, bytes)
  assert.match(String(result.headers['content-disposition']), /^attachment; .*filename\*=UTF-8''/)
  assert.match(String(result.headers['cache-control']), /no-store/)
  assert.equal(result.headers['x-content-type-options'], 'nosniff')
  assert.equal((await ivan.send(status, remove(3))).statusCode, 403)
  assert.equal((await anna.send(status, remove(1))).statusCode, 412)
  const cmd = remove(3)
  for (const request of [cmd, cmd]) assert.equal((await anna.send(status, request)).statusCode, 204)
  assert.equal((await anna.send(path)).statusCode, 404)
  assert.equal(await drain(), 1)
  assert.equal(await store.find(object.object_key), null)
  assert.ok(!logs.join('').includes(bytes.toString()))
  assert.ok(!logs.join('').includes(meta.filename))
})

test('Q1-03 W2-03: bad metadata, quota, expired or altered bodies are rejected before publication', async (t) => {
  const { anna, list, reserve, drain, objects, db } = await setup(t)
  for (const extra of [
    { filename: 'прайс.exe' },
    { filename: '../прайс.txt' },
    { size_bytes: 0 },
    { media_type: 'image/jpeg' },
    { sha256: 'bad' },
  ])
    assert.equal((await anna.send(list, post({ ...meta, ...extra }))).statusCode, 422)
  assert.equal((await anna.send(list, post({ ...meta, size_bytes: 25 * 1024 * 1024 + 1 }))).statusCode, 413)
  assert.equal((await objects()).length, 0)
  const id = await reserve()
  const altered = upload(Buffer.alloc(bytes.length, 1))
  const invalid = await anna.send(content(id), altered)
  assert.equal(invalid.statusCode, 422, invalid.body)
  assert.equal((await anna.send(file(id))).json().reason, 'CHECKSUM')
  assert.equal((await anna.send(content(await reserve()), upload(Buffer.from('short')))).statusCode, 422)
  const expired = await reserve()
  await withTenant(db, smoke.north, (tx) =>
    sql`update public.attachment_objects set next_at=now()-interval '1 second',expires_at=now()-interval '1 second' where action='EXPIRE'`.execute(
      tx,
    ),
  )
  assert.equal((await anna.send(content(expired), upload())).statusCode, 410)
  for (let i = 0; i < 4; i++) await drain()
  assert.equal((await anna.send(file(expired))).json().reason, 'EXPIRED')
  const selection_id = randomUUID()
  const batch = await Promise.all(
    Array.from({ length: 11 }, () => anna.send(list, post({ ...meta, selection_id }))),
  )
  assert.equal(batch.filter((r) => r.statusCode === 201).length, 10)
  assert.equal(batch.filter((r) => r.statusCode === 422).length, 1)
})

test('W2-03 Q1-03: wrong file signature and antivirus rejection produce a private reason and purge the object', async (t) => {
  const { anna, ivan, reserve, send, drain, store, objects } = await setup(t)
  for (const [extra, reason] of [
    [{ filename: 'фото.png', media_type: 'image/png' }, 'TYPE_MISMATCH'],
    [{}, 'INFECTED'],
  ] as const) {
    const id = await reserve(extra)
    const scanId = await send(id)
    const object = (await objects()).find((o) => o.id === scanId)!
    assert.ok(await store.find(object.object_key))
    await drain(async () => (reason === 'INFECTED' ? 'INFECTED' : 'CLEAN'))
    const result = (await anna.send(file(id))).json()
    assert.equal(result.state, 'REJECTED')
    assert.equal(result.reason, reason)
    assert.equal((await ivan.send(file(id))).statusCode, 404)
    assert.equal((await anna.send(content(id))).statusCode, 409)
    await drain()
    assert.equal(await store.find(object.object_key), null)
  }
})

test('B1-05 W2-03 AC-W2-03: internal attachment inherits the comment ACL before and after delivery and is detached on deletion', async (t) => {
  const { anna, ivan, elena, reserve, issue, list, send, drain, db, objects, store } = await setup(t)
  const policy = async (users: string[], version: number) => {
    const grants = users.map((user_id) => ({
      subject: { user_id },
      effect: 'ALLOW',
      action: 'comment.internal',
    }))
    const res = await anna.send(project + '/permission-scheme', {
      method: 'PUT',
      body: { grants, bindings: [] },
      version,
    })
    assert.equal(res.statusCode, 200, res.body)
  }
  await policy([smoke.anna, smoke.ivan], 1)
  const note = await anna.send(issue + '/comments', post({ body: 'Не публиковать', visibility: 'INTERNAL' }))
  const comment_id = note.json().id
  assert.equal(note.statusCode, 201, note.body)
  const watch = { method: 'PUT' as const, body: { enabled: true } }
  for (const member of [ivan, elena])
    assert.equal((await member.send(issue + '/watch', watch)).statusCode, 200)
  const id = await reserve({ comment_id })
  await send(id)
  await drain()
  const url = content(id)
  assert.equal((await ivan.send(url)).statusCode, 200)
  assert.equal((await elena.send(url)).statusCode, 404)
  assert.equal((await elena.send(file(id))).statusCode, 404)
  assert.equal((await elena.send(list + '?comment_id=' + comment_id)).statusCode, 404)
  assert.deepEqual((await ivan.send(list)).json().data, [])
  assert.equal((await ivan.send(list + '?comment_id=' + comment_id)).json().data.length, 1)
  await drainOnce(db, { maxPerTenant: 100 })
  assert.equal((await ivan.send('/notifications')).json().data.length, 1)
  assert.equal((await elena.send('/notifications')).json().data.length, 0)
  await policy([smoke.anna], 2)
  assert.equal((await ivan.send(url)).statusCode, 404)
  assert.equal((await ivan.send('/notifications')).json().data.length, 0)
  assert.equal((await anna.send('/comments/' + comment_id, remove(1))).statusCode, 204)
  assert.equal((await anna.send(url)).statusCode, 404)
  const [item] = await objects()
  await drain()
  assert.equal(await store.find(item!.object_key), null)
})

test('W2-03 AC-B1-02: known download, list, metadata and subscription all close when the group is removed', async (t) => {
  const { anna, ivan, create, reserve, send, drain, db } = await setup(t)
  const group = (await anna.send('/groups', post({ name: 'Контракты', user_ids: [smoke.ivan] }))).json()
  const level = await anna.send(
    project + '/security-levels',
    post({ name: 'Группа', members: [{ role: 'project_admin' }, { group_id: group.id }] }),
  )
  const issue = await create({ security_level_id: level.json().id }),
    list = issue + '/attachments'
  const req = { method: 'PUT' as const, body: { enabled: true }, key: randomUUID() }
  assert.equal((await ivan.send(issue + '/watch', req)).statusCode, 200)
  const id = await reserve({}, list)
  await send(id)
  await drain()
  assert.equal((await ivan.send(content(id))).statusCode, 200)
  const removed = await anna.send('/groups/' + group.id, {
    method: 'PATCH',
    version: 1,
    body: { user_ids: [] },
  })
  assert.equal(removed.statusCode, 200, removed.body)
  await drainOnce(db, { maxPerTenant: 100 })
  for (const url of [list, content(id), file(id)]) {
    const hidden = await ivan.send(url)
    assert.equal(hidden.statusCode, 404)
    assert.ok(!hidden.body.includes(meta.filename))
  }
  assert.equal((await ivan.send(issue + '/watch', req)).statusCode, 404)
  assert.equal((await ivan.send('/notifications')).json().data.length, 0)
  const inbox = await withTenant(db, smoke.north, (tx) =>
    tx.selectFrom('notifications').select('id').where('user_id', '=', smoke.ivan).execute(),
  )
  assert.deepEqual(inbox, [])
})

test('W2-03 Q1-03: document links are metadata only and reference holds protect stored versions', async (t) => {
  const { ivan, anna, list, reserve, send, drain, db, objects, store, retry } = await setup(t)
  const link = { kind: 'LINK', filename: 'Видео встречи', url: 'https://example.invalid/watch' }
  for (const url of [
    'http://example.invalid/',
    'javascript:void(0)',
    'https://example:pw@example.invalid/',
    '//example.invalid',
  ])
    assert.equal((await anna.send(list, post({ ...link, url }))).statusCode, 422)
  const added = await ivan.send(list, post(link))
  assert.equal(added.statusCode, 201, added.body)
  assert.equal(added.json().url, link.url)
  assert.equal((await anna.send(content(added.json().id))).statusCode, 404)
  assert.equal((await objects()).length, 0)
  assert.equal((await anna.send(file(added.json().id), remove(1))).statusCode, 204)
  const id = await reserve()
  await send(id)
  await drain()
  const [item] = await objects()
  const key = item!.object_key
  await withTenant(db, smoke.north, (tx) =>
    tx
      .insertInto('attachment_holds')
      .values({ tenant_id: smoke.north, object_key: key, expires_at: new Date(Date.now() + 3600000) })
      .execute(),
  )
  assert.equal((await anna.send(file(id), remove(3))).statusCode, 204)
  await drain()
  assert.ok(await store.find(key))
  await withTenant(db, smoke.north, (tx) =>
    tx.deleteFrom('attachment_holds').where('object_key', '=', key).execute(),
  )
  await retry()
  await drain()
  assert.equal(await store.find(key), null)
  await assert.rejects(
    withTenant(db, smoke.north, (tx) =>
      tx
        .insertInto('attachment_holds')
        .values({ tenant_id: smoke.north, object_key: key, expires_at: new Date(Date.now() + 3600000) })
        .execute(),
    ),
    { code: '23514' },
  )
})

test('W2-03 A3-04: a lost response and concurrent upload can only publish the original bytes once', async (t) => {
  const { anna, store, db, reserve, send, drain } = await setup(t)
  const data = Buffer.alloc(1024 * 1024 + 17, 65)
  const id = await reserve({ size_bytes: data.length, sha256: hash(data) })
  const ctx = { user_id: smoke.anna, tenant_id: smoke.north, trace_id: randomUUID() }
  const cmd = { id, version: 1, key: randomUUID() }
  async function* stream() {
    yield data.subarray(0, 500)
    yield data.subarray(500)
  }
  const gate = () => {
    let resolve!: () => void
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    return { promise, resolve }
  }
  const pending = gate(),
    release = gate()
  const interrupted = uploadContent(
    db,
    {
      ...store,
      put: async (key, body, sha) => {
        await store.put(key, body, sha)
        pending.resolve()
        await release.promise
        throw Error('Transport closed after storage')
      },
    },
    ctx,
    cmd,
    stream(),
  )
  await Promise.race([pending.promise, interrupted])
  try {
    await assert.rejects(uploadContent(db, store, ctx, cmd, stream()), { code: 'IN_PROGRESS' })
  } finally {
    release.resolve()
  }
  await assert.rejects(interrupted, { code: 'DEPENDENCY_UNAVAILABLE' })
  const req = { ...upload(data), key: cmd.key }
  assert.equal((await anna.send(content(id), req)).statusCode, 204)
  assert.equal((await anna.send(file(id) + '/complete', post({}, 1))).statusCode, 202)
  await drain()
  assert.equal((await anna.send(content(id), req)).statusCode, 204)
  assert.equal((await anna.send(content(id))).rawPayload.length, data.length)
  await assert.rejects(
    downloadContent(
      db,
      {
        ...store,
        get: async () => {
          throw Error('offline')
        },
      },
      ctx,
      id,
    ),
    { code: 'DEPENDENCY_UNAVAILABLE' },
  )
  await assert.rejects(
    downloadContent(
      db,
      {
        ...store,
        get: async (...args) => {
          const result = await store.get(...args)
          assert.equal((await anna.send(file(id), remove(3))).statusCode, 204)
          return result
        },
      },
      ctx,
      id,
    ),
    { code: 'NOT_FOUND' },
  )
  const other = await reserve()
  await send(other)
  assert.equal((await anna.send(file(other))).json().state, 'SCANNING')
  await drain()
  await drain(async () => {
    assert.equal((await anna.send(file(other), remove(2))).statusCode, 204)
    return 'CLEAN'
  })
  assert.equal((await anna.send(file(other))).statusCode, 404)
  await drain()
})

test('W2-03 Q1-03: bad stored checksum, permission loss and interrupted cleanup never produce a visible file', async (t) => {
  const { anna, ivan, db, reserve, send, drain, store, retry, objects } = await setup(t)
  const corrupt = await reserve()
  await send(corrupt)
  assert.equal(
    await processFiles(
      db,
      {
        ...store,
        get: async () => {
          throw new ObjectMismatch()
        },
      },
      clean,
    ),
    1,
  )
  assert.equal((await anna.send(file(corrupt))).json().reason, 'CHECKSUM')
  assert.equal(
    await processFiles(
      db,
      {
        ...store,
        remove: async () => {
          throw Error('offline')
        },
      },
      clean,
    ),
    1,
  )
  assert.equal(await drain(), 0)
  await retry()
  assert.equal(await drain(), 1)
  const id = await reserve()
  await send(id)
  const grants = [{ subject: { user_id: smoke.anna }, action: 'file.add', effect: 'DENY' }]
  const response = await anna.send(project + '/permission-scheme', {
    method: 'PUT',
    body: { grants, bindings: [] },
    version: 1,
  })
  assert.equal(response.statusCode, 200, response.body)
  await drain()
  assert.equal((await anna.send(file(id))).json().reason, 'ACCESS_CHANGED')
  assert.equal((await ivan.send(file(id))).statusCode, 404)
  await drain()
  for (const object of await objects()) assert.equal(await store.find(object.object_key), null)
})

test('AC-W1-03 W1-07 W2-03: cloning gives ready attachments independent lifetimes while pending objects stay private', async (t) => {
  const { anna, reserve, send, drain, objects, issue, list } = await setup(t)
  const fileId = await reserve()
  await send(fileId)
  await drain()
  await reserve({ filename: 'pending.txt' })
  const link = { kind: 'LINK', filename: 'Справочник', url: 'https://example.invalid/info' }
  assert.equal((await anna.send(list, post(link))).statusCode, 201)
  const clone = await anna.send(issue + '/clone', post({ summary: 'Копия', include: ['ATTACHMENTS'] }, 1))
  assert.equal(clone.statusCode, 201, clone.body)
  const files = (await anna.send('/issues/' + clone.json().issue.id + '/attachments')).json().data
  assert.equal(files.length, 2)
  assert.equal(files.find((f: { kind: string }) => f.kind === 'LINK').url, link.url)
  const copy = files.find((f: { kind: string }) => f.kind === 'FILE')
  assert.notEqual(copy.id, fileId)
  assert.deepEqual((await anna.send(content(copy.id))).rawPayload, bytes)
  assert.equal((await anna.send(file(copy.id), remove(copy.version))).statusCode, 204)
  await drain()
  assert.equal((await anna.send(content(copy.id))).statusCode, 404)
  assert.deepEqual((await anna.send(content(fileId))).rawPayload, bytes)
  assert.equal((await objects()).filter((o) => o.storage_version && !o.purged_at).length, 1)
})

test('W5-05 W2-03: final deletion releases bytes only after the last independent clone', async (t) => {
  const { db, anna, store, objects, reserve, send, drain, issue } = await setup(t)
  const id = await reserve()
  await send(id)
  await drain()
  const key = (await objects())[0]!.object_key
  const clone = await anna.send(
    issue + '/clone',
    post({ summary: 'Отдельная копия', include: ['ATTACHMENTS'] }, 1),
  )
  assert.equal(clone.statusCode, 201, clone.body)
  const copy = '/issues/' + clone.json().issue.id
  const erase = async (path: string) => {
    const row = (await anna.send(path)).json()
    assert.equal((await anna.send(path, remove(row.version))).statusCode, 200)
    await withTenant(db, smoke.north, (tx) =>
      sql`update public.issues set deleted_at=clock_timestamp()-interval '31 days' where id=${row.id}`.execute(
        tx,
      ),
    )
    assert.equal(await purgeIssues(db), 1)
    await drain()
  }
  await erase(issue)
  assert.ok(await store.find(key))
  const second = (await anna.send(copy + '/attachments')).json().data[0]
  assert.deepEqual((await anna.send(content(second.id))).rawPayload, bytes)
  await erase(copy)
  assert.equal(await store.find(key), null)
  assert.ok((await objects())[0]!.purged_at)
})
