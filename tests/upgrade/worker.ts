import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Config } from '../../packages/adapters/src/config.js'

export async function eventually(done: () => Promise<boolean>) {
  const deadline = Date.now() + 20000
  while (!(await done())) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for the upgrade checkpoint.')
    await wait(100)
  }
}

// The child receives only the disposable application connection. No migration
// credentials, provider settings or outbound integrations belong in this test.
export async function withWorker(
  cwd: string,
  config: Config,
  initial: boolean,
  verify: (ready: boolean[]) => Promise<void>,
) {
  const child = fork(fileURLToPath(import.meta.url), ['worker'], {
    cwd,
    execArgv: ['--import', 'tsx'],
    silent: true,
    env: {
      ...Object.fromEntries(['SystemRoot', 'TEMP', 'TMP', 'PATH'].map((k) => [k, process.env[k]])),
      NODE_ENV: 'test',
      DATABASE_URL: config.DATABASE_URL,
      API_HOST: '127.0.0.1',
      API_PORT: String(config.API_PORT),
      WEB_ORIGIN: config.WEB_ORIGIN,
      SESSION_SECRET: randomBytes(32).toString('hex'),
      METRICS_TOKEN: randomBytes(32).toString('hex'),
      MAIL_MODE: 'file',
      MAIL_FROM: 'robot@upgrade.test',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: '1',
      S3_BUCKET: 'upgrade-test',
      S3_ACCESS_KEY: randomUUID(),
      S3_SECRET_KEY: randomUUID(),
      S3_ENDPOINT: 'http://127.0.0.1:1',
    },
  })
  const finished = once(child, 'exit')
  const timeout = setTimeout(() => child.kill(), 60000)
  const ready: boolean[] = []
  let failure = false
  for (const input of [child.stdout!, child.stderr!]) {
    createInterface({ input }).on('line', (line) => {
      if (!line.startsWith('{')) return
      try {
        const record = JSON.parse(line) as { operation?: string; ready?: boolean; severity?: string }
        if (record.operation === 'worker.readiness' && typeof record.ready === 'boolean')
          ready.push(record.ready)
        if (record.severity === 'ERROR') failure = true
      } catch {
        failure = true
      }
    })
  }
  try {
    await eventually(async () => {
      assert.equal(child.exitCode, null, 'Worker stopped during startup.')
      return ready.length > 0
    })
    assert.equal(ready[0], initial)
    await verify(ready)
    assert.equal(child.exitCode, null)
  } finally {
    try {
      if (child.connected) child.send('stop')
      const [code] = await finished
      assert.equal(code, 0, 'Worker failed to stop normally.')
      assert.equal(failure, false, 'Worker reported an error.')
    } finally {
      clearTimeout(timeout)
    }
  }
}

// Deliver the normal shutdown signal from inside the child on Windows too.
if (process.send && process.argv[2] === 'worker') {
  process.once('message', () => process.emit('SIGTERM', 'SIGTERM'))
  await import(pathToFileURL(resolve('apps/worker/src/main.ts')).href)
}
