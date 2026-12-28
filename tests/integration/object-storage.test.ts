import assert from 'node:assert/strict'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { test } from 'node:test'
import { temporaryObjects } from '../fixtures/objects.js'
import { readConfig } from '../../packages/adapters/src/config.js'
import { privateStore } from '../../packages/adapters/src/objects.js'
import { ListObjectVersionsCommand } from '@aws-sdk/client-s3'

test('Q1-03 Q1-06: a real private bucket stores immutable versions, detects substitution and removes exact copies', async (t) => {
  const { client, config, close } = await temporaryObjects(readConfig())
  t.after(close)
  const bucket = privateStore(config, client)
  const data = randomBytes(74218),
    digest = createHash('sha256').update(data).digest('hex')
  const key = randomUUID() + '/quarantine/' + randomUUID()
  assert.equal(await bucket.find(key), null)
  const version = await bucket.put(key, data, digest)
  assert.ok(version && version !== 'null')
  const publicRead = await fetch(config.S3_ENDPOINT + '/' + config.S3_BUCKET + '/' + key)
  await publicRead.body?.cancel()
  assert.ok([403, 404].includes(publicRead.status), String(publicRead.status))
  assert.equal(await bucket.put(key, data, digest), version)
  const other = randomBytes(data.length)
  await assert.rejects(bucket.put(key, other, createHash('sha256').update(other).digest('hex')))
  assert.deepEqual(await bucket.get(key, version, data.length, digest), data)
  await assert.rejects(bucket.get(key, version, data.length + 1, digest))
  await assert.rejects(bucket.get(key, version, data.length, '0'.repeat(64)))
  const versions = () => client.send(new ListObjectVersionsCommand({ Bucket: config.S3_BUCKET, Prefix: key }))
  assert.equal((await versions()).Versions?.length, 1)
  await bucket.remove(key, version)
  assert.equal((await versions()).Versions?.length ?? 0, 0)
  await assert.rejects(bucket.get(key, version, data.length, digest))
})
