import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ObjectDecoder } from '../../packages/adapters/src/backup-files.js'

const tenant_id = randomUUID()
const body = Buffer.from('a file in a private bucket')
const invalid = { code: 'INVALID_ARCHIVE' }
const descriptor = (override = {}) =>
  Buffer.from(
    JSON.stringify({
      id: '10000000-0000-4000-8000-000000000001',
      tenant_id,
      object_key: tenant_id + '/quarantine/' + randomUUID(),
      storage_version: 'version-1',
      size_bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
      ...override,
    }),
  )

test('Q1-06: restore only whole objects in descriptor order, never release a partial file', async () => {
  const seen: Buffer[] = []
  const decoder = new ObjectDecoder(async (_entry, data) => {
    seen.push(data)
  })
  const first = descriptor()
  await decoder.accept(3, first)
  await decoder.accept(4, body.subarray(0, 7))
  assert.equal(seen.length, 0)
  assert.throws(() => decoder.finish(), invalid)
  await assert.rejects(decoder.accept(3, first), invalid)
  await decoder.accept(4, body.subarray(7))
  assert.deepEqual(seen, [body])
  await assert.rejects(decoder.accept(3, first), invalid)
  assert.equal(decoder.finish().count, 1)
})
test('Q1-06: reject inconsistent storage references, sizes and contents before replay', async () => {
  const never = async () => {
    assert.fail('invalid file was released')
  }
  const decoder = new ObjectDecoder(never)
  for (const record of [
    Buffer.from('invalid'),
    descriptor({ size_bytes: 0 }),
    descriptor({ size_bytes: 26214401 }),
    descriptor({ storage_version: 'null' }),
    descriptor({ tenant_id: randomUUID() }),
  ])
    await assert.rejects(decoder.accept(3, record), invalid)
  await assert.rejects(decoder.accept(4, body), invalid)
  await decoder.accept(3, descriptor())
  await assert.rejects(decoder.accept(4, Buffer.concat([body, body])), invalid)
  await assert.rejects(decoder.accept(4, Buffer.alloc(body.length)), invalid)
})
