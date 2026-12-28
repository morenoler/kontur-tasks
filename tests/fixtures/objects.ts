import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, basename, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  ListObjectVersionsCommand,
} from '@aws-sdk/client-s3'
import { isLoopback, type Config } from '../../packages/adapters/src/config.js'
import { objectClient, prepareBucket } from '../../packages/adapters/src/objects.js'

async function freePort() {
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  listener.close()
  await once(listener, 'close')
  if (!address || typeof address === 'string') throw Error('Expected a local port')
  return address.port
}

// Windows can use a dedicated server process instead of a shared Compose service.
// It receives fresh credentials and cannot inherit application or database secrets.
async function localServer(binary: string, config: Config) {
  const dir = await mkdtemp(resolve(tmpdir(), 'kontur-objects-'))
  const data = resolve(dir, 'data')
  await mkdir(data)
  const port = await freePort()
  const endpoint = 'http://127.0.0.1:' + port
  const key = randomBytes(10).toString('hex').toUpperCase(),
    secret = randomBytes(24).toString('hex')
  const child = spawn(
    binary,
    ['server', '--address', '127.0.0.1:' + port, '--console-address', '127.0.0.1:0', data],
    {
      cwd: dir,
      windowsHide: true,
      stdio: 'ignore',
      env: {
        SystemRoot: process.env.SystemRoot,
        PATH: process.env.PATH,
        TEMP: dir,
        TMP: dir,
        HOME: dir,
        RUSTFS_ACCESS_KEY: key,
        RUSTFS_SECRET_KEY: secret,
        RUSTFS_CONSOLE_ENABLE: 'false',
        RUSTFS_OBS_LOGGER_LEVEL: 'error',
      },
    },
  )
  const stopped = new Promise<void>((done) => child.once('close', () => done()))
  let failure = false
  child.once('error', () => {
    failure = true
  })
  async function stop() {
    if (child.exitCode === null && !child.killed) child.kill()
    await stopped
    if (dirname(dir) !== resolve(tmpdir()) || !basename(dir).startsWith('kontur-objects-'))
      throw Error('Unexpected temporary path')
    await rm(dir, { recursive: true, force: true, maxRetries: 4 })
  }
  for (let i = 0; i < 150 && !failure && child.exitCode === null; i++) {
    const res = await fetch(endpoint + '/health', { signal: AbortSignal.timeout(500) }).catch(() => undefined)
    if (res?.ok) {
      await res.body?.cancel()
      return { config: { ...config, S3_ENDPOINT: endpoint, S3_ACCESS_KEY: key, S3_SECRET_KEY: secret }, stop }
    }
    await res?.body?.cancel()
    await delay(100)
  }
  await stop()
  throw Error('RustFS failed to start')
}

export async function temporaryObjects(base: Config) {
  if (
    base.NODE_ENV !== 'test' ||
    !isLoopback(new URL(base.S3_ENDPOINT).hostname) ||
    !base.S3_BUCKET.endsWith('-test')
  )
    throw Error('Expected isolated test storage')
  const native = process.env.RUSTFS_TEST_BIN
    ? await localServer(process.env.RUSTFS_TEST_BIN, base)
    : undefined
  const Bucket = 'kontur-' + randomBytes(10).toString('hex') + '-test'
  const config = { ...(native?.config ?? base), S3_BUCKET: Bucket }
  const client = objectClient(config)
  let created = false
  const close = async () => {
    try {
      if (created && !native) {
        // Only the bucket created by this exact fixture is eligible for cleanup.
        for (;;) {
          const versions = await client.send(new ListObjectVersionsCommand({ Bucket }))
          const objects = [...(versions.Versions ?? []), ...(versions.DeleteMarkers ?? [])]
          for (const { Key, VersionId } of objects)
            await client.send(new DeleteObjectCommand({ Bucket, Key, VersionId }))
          if (!versions.IsTruncated) break
        }
        await client.send(new DeleteBucketCommand({ Bucket }))
      }
    } finally {
      client.destroy()
      await native?.stop()
    }
  }
  try {
    await client.send(new CreateBucketCommand({ Bucket }))
    created = true
    await prepareBucket(client, Bucket)
    return { config, client, close }
  } catch (error) {
    await close()
    throw error
  }
}
