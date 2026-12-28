import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { sql } from 'kysely'
import { serviceFixture } from '../fixtures/service.js'
import { type Browser, smoke } from '../fixtures/api.js'
import { privateStore } from '../../packages/adapters/src/objects.js'
import { processFiles } from '../../apps/worker/src/files.js'
import { downloadContent } from '../../packages/domain/src/file-transfer.js'
import { portalDownload } from '../../packages/domain/src/service-uploads.js'
import { Problem } from '../../packages/domain/src/errors.js'

const data = Buffer.from('Приложение к обращению')
const body = {
  filename: 'Инструкция.txt',
  media_type: 'text/plain',
  size_bytes: data.length,
  sha256: createHash('sha256').update(data).digest('hex'),
}
const post = (body: unknown, version?: number) => ({
  method: 'POST' as const,
  body,
  version,
  key: randomUUID(),
})
const put = (body: unknown, version = 1) => ({ method: 'PUT' as const, body, version, key: randomUUID() })
const base = '/portal/help',
  requests = base + '/requests'
async function attachments(t: TestContext) {
  const f = await serviceFixture(t, true)
  const store = privateStore(f.config)
  t.after(() => store.close())
  const scan = (status: 'CLEAN' | 'INFECTED' = 'CLEAN') => processFiles(f.db, store, async () => status)
  const card = (id: string) => requests + '/' + id
  const reserve = async (user: Browser = f.customer, request_id?: string, meta = body) => {
    const agent = user === f.agent
    const url = agent ? '/service/requests/' + request_id + '/uploads' : base + '/uploads'
    const target = agent ? {} : request_id ? { request_id } : { form_revision_id: f.input.form_revision_id }
    const created = await user.send(url, post({ ...meta, ...target }))
    assert.equal(created.statusCode, 201, created.body)
    const id = created.json().id as string
    const path = (agent ? '/service' : base) + '/uploads/' + id
    const send = async () => {
      const binary = put(data)
      const response = await user.send(path + '/content', binary)
      assert.equal(response.statusCode, 204, response.body)
      assert.equal((await user.send(path + '/content', binary)).statusCode, 204)
      const accepted = await user.send(path + '/complete', post({}, 1))
      assert.equal(accepted.statusCode, 202, accepted.body)
      assert.equal(accepted.json().state, 'SCANNING')
    }
    const read = async () => user.send(path)
    const complete = async () => {
      await send()
      await scan()
      const result = await read()
      assert.equal(result.json().state, 'READY', result.body)
    }
    return { id, path, send, read, complete }
  }
  return { ...f, store, reserve, scan, card }
}

test('S1-01 S1-04 AC-S1-02: only ready files bind once; private notes do not affect the customer projection or downloads', async (t) => {
  const f = await attachments(t)
  const { customer, agent, second, admin } = f
  const file = await f.reserve()
  const input = { ...f.input, attachment_ids: [file.id] }
  assert.equal((await second.send(file.path)).statusCode, 404)
  assert.equal((await customer.send(requests, post(input))).statusCode, 422)
  await file.send()
  assert.equal((await customer.send(requests, post(input))).statusCode, 422)
  assert.equal((await customer.send(requests)).json().data.length, 0)
  await f.scan()
  assert.equal((await file.read()).json().state, 'READY')
  const command = post(input)
  const created = await customer.send(requests, command)
  assert.equal(created.statusCode, 201, created.body)
  const record = created.json()
  assert.equal(record.attachments.length, 1)
  assert.equal(record.attachments[0].id, file.id)
  assert.deepEqual((await customer.send(requests, command)).json(), record)
  assert.equal((await customer.send(requests, post(input))).statusCode, 404)
  assert.equal((await customer.send(requests)).json().data.length, 1)
  const path = f.card(record.id)
  const download = path + '/attachments/'
  const good = await customer.send(download + file.id)
  assert.equal(good.statusCode, 200, good.body)
  assert.deepEqual(good.rawPayload, data)
  assert.match(String(good.headers['content-disposition']), /^attachment;/)
  assert.equal((await second.send(download + file.id)).statusCode, 404)
  const note = await f.reserve(agent, record.id)
  await note.complete()
  const respond = (visibility: string, id: string) =>
    agent.send(
      '/service/requests/' + record.id + '/replies',
      post({
        body: visibility === 'SHARED' ? 'Инструкция приложена' : 'Закрытый источник',
        visibility,
        attachment_ids: [id],
      }),
    )
  const privateReply = await respond('INTERNAL', note.id)
  assert.equal(privateReply.statusCode, 201, privateReply.body)
  assert.deepEqual((await customer.send(path)).json(), record)
  assert.equal((await customer.send(download + note.id)).statusCode, 404)
  assert.equal(
    (await customer.send(requests + '?q=' + encodeURIComponent('Закрытый источник'))).json().data.length,
    0,
  )
  assert.equal((await respond('SHARED', note.id)).statusCode, 404)
  const attachment = await f.reserve(agent, record.id)
  await attachment.complete()
  const shared = await respond('SHARED', attachment.id)
  assert.equal(shared.statusCode, 201, shared.body)
  const view = await customer.send(path)
  assert.equal(view.json().replies.length, 1)
  assert.equal(view.json().replies[0].attachments[0].id, attachment.id)
  assert.deepEqual((await customer.send(download + attachment.id)).rawPayload, data)
  const share = await customer.send(path + '/share', put({ shared_org_id: f.org_id }, view.json().version))
  assert.equal(share.statusCode, 200, share.body)
  assert.equal((await second.send(download + attachment.id)).statusCode, 200)
  const draft = await f.reserve(second, record.id)
  await draft.send()
  const remove = async () => {
    const changed = await admin.send(
      '/service/organizations/' + f.org_id,
      put({ name: 'Доставка', active: true, user_ids: [f.customer_id] }),
    )
    assert.equal(changed.statusCode, 200, changed.body)
  }
  const actor = { tenant_id: smoke.north, user_id: f.second_id, trace_id: randomUUID() }
  await assert.rejects(
    downloadContent(
      f.db,
      {
        put: f.store.put,
        async get() {
          await remove()
          return data
        },
      },
      actor,
      attachment.id,
      (tx, ctx, id) => portalDownload(tx, ctx, 'help', record.id, id),
    ),
    (error) => error instanceof Problem && error.code === 'NOT_FOUND',
  )
  await f.scan()
  const rejected = await f.run(smoke.anna, (tx) =>
    tx.selectFrom('portal_uploads').select('reason').where('id', '=', draft.id).executeTakeFirstOrThrow(),
  )
  assert.equal(rejected.reason, 'ACCESS_CHANGED')
  assert.equal((await second.send(download + file.id)).statusCode, 404)
  assert.equal((await second.send(path)).statusCode, 404)
})

test('S1-01 W2-03: temporary files support malware rejection, expiration and quota release after 24 hours', async (t) => {
  const f = await attachments(t)
  const { customer } = f
  const usage = async () =>
    f.run(smoke.anna, async (tx) =>
      Number(
        (
          await tx
            .selectFrom('quota_counters')
            .select('used')
            .where('resource', '=', 'STORAGE_BYTES')
            .executeTakeFirst()
        )?.used ?? 0,
      ),
    )
  const baseline = await usage()
  const file = await f.reserve()
  assert.equal(await usage(), baseline + data.length)
  await file.send()
  await f.scan('INFECTED')
  assert.equal((await file.read()).json().reason, 'INFECTED')
  assert.equal(await usage(), baseline)
  await f.scan()
  const mismatch = await f.reserve()
  assert.equal((await customer.send(mismatch.path + '/content', put(Buffer.from('other')))).statusCode, 422)
  assert.equal((await mismatch.read()).json().state, 'REJECTED')
  await f.scan()
  const expired = await f.reserve()
  await expired.complete()
  const key = await f.run(smoke.anna, async (tx) => {
    const row = await tx
      .selectFrom('portal_uploads')
      .select('object_key')
      .where('id', '=', expired.id)
      .executeTakeFirstOrThrow()
    const entry = await tx
      .selectFrom('attachment_objects')
      .select(['expires_at', 'created_at'])
      .where('object_key', '=', row.object_key)
      .executeTakeFirstOrThrow()
    assert.ok(entry.expires_at.getTime() - entry.created_at.getTime() >= 86400000 - 100)
    await tx
      .updateTable('attachment_objects')
      .set({
        expires_at: sql<Date>`now()-interval '1 second'`,
        next_at: sql<Date>`now()-interval '1 second'`,
      })
      .where('object_key', '=', row.object_key)
      .execute()
    return row.object_key
  })
  assert.equal(
    (await customer.send(requests, post({ ...f.input, attachment_ids: [expired.id] }))).statusCode,
    410,
  )
  await f.scan()
  assert.equal((await expired.read()).json().reason, 'EXPIRED')
  await f.scan()
  assert.equal(await f.store.find(key), null)
  assert.equal(await usage(), baseline)
})
