import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rmdir, stat, unlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { createMailer } from '../../packages/adapters/src/mail.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { seedProjects } from '../../packages/db/src/seed-projects.js'
import { temporaryDatabase } from '../fixtures/database.js'

const host = '127.0.0.1'

async function listen(server: Server) {
  server.listen(0, host)
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return address.port
}

async function start(
  target: 'api' | 'worker',
  url: string,
  port: number,
  worker?: { expected: boolean; readiness: boolean[]; errors: string[] },
) {
  const child = fork(fileURLToPath(import.meta.url), [target], {
    execArgv: ['--import', 'tsx'],
    env: { ...process.env, DATABASE_URL: url, API_HOST: host, API_PORT: String(port), MAIL_MODE: 'file' },
    silent: true,
  })
  const exited = once(child, 'exit')
  const lines = createInterface({ input: child.stdout! })
  const warnings = createInterface({ input: child.stderr! })
  warnings.on('line', (line: string) => {
    if (worker && line.startsWith('{')) worker.errors.push(line)
  })
  const ready = new Promise<void>((resolve, reject) => {
    lines.on('line', (line: string) => {
      if (!line.startsWith('{')) return
      const record = JSON.parse(line)
      if (target === 'api' && record.operation === 'api.started' && record.port === port) resolve()
      if (target === 'worker' && record.operation === 'worker.readiness') {
        worker?.readiness.push(record.ready)
        if (record.ready === (worker?.expected ?? true)) resolve()
      }
    })
    lines.on('close', () => reject(new Error('Service stopped before startup: ' + target)))
  })
  const timeout = setTimeout(() => child.kill(), 30_000)
  const stop = async () => {
    try {
      if (child.connected) child.send('stop')
      const [code] = await exited
      assert.equal(code, 0, 'Unexpected ' + target + ' exit')
    } finally {
      clearTimeout(timeout)
    }
  }
  try {
    await ready
    return stop
  } catch (error) {
    clearTimeout(timeout)
    if (child.exitCode === null) child.kill()
    await exited
    throw error
  }
}

// The same test module is forked with a private IPC channel. On Windows SIGTERM from the
// parent forcibly kills a process, so the worker receives its normal stop event inside the child.
if (process.send && process.argv[2] === 'worker') {
  process.once('message', () => process.emit('SIGTERM', 'SIGTERM'))
  await import('../../apps/worker/src/main.js')
} else if (process.send && process.argv[2] === 'api') {
  process.once('message', () => process.exit(0))
  await import('../../apps/api/src/main.js')
} else {
  test('Q1-01 Q1-07: both worker loops wait for pending migrations and recover in the same process', async (t) => {
    const cluster = await temporaryDatabase(false)
    t.after(cluster.close)
    const worker = { expected: false, readiness: [] as boolean[], errors: [] as string[] }
    const stop = await start('worker', cluster.config.DATABASE_URL, cluster.config.API_PORT, worker)
    try {
      assert.deepEqual(worker.readiness, [false])
      await cluster.upgrade()
      const until = Date.now() + 10000
      while (!worker.readiness.includes(true) && Date.now() < until) await wait(50)
      assert.deepEqual(worker.readiness, [false, true])
    } finally {
      await stop()
    }
    assert.deepEqual(worker.errors, [])
  })

  test('Q1-01 Q1-05: a failed job poll emits a redacted error and does not block the event journal', async (t) => {
    const cluster = await temporaryDatabase()
    t.after(cluster.close)
    await seedSmoke(cluster.db, cluster.config, randomUUID())
    await seedProjects(cluster.db, cluster.config)
    // Only this disposable database is affected. Outbox delivery must stay available.
    const admin = new pg.Client({ connectionString: cluster.adminUrl })
    await admin.connect()
    try {
      await admin.query('ALTER TABLE public.jobs RENAME TO jobs_unavailable')
    } finally {
      await admin.end()
    }
    const worker = { expected: true, readiness: [] as boolean[], errors: [] as string[] }
    const stop = await start('worker', cluster.config.DATABASE_URL, cluster.config.API_PORT, worker)
    const delivered = () =>
      withTenant(cluster.db, smoke.north, (tx) =>
        tx
          .selectFrom('event_journal')
          .select('event_id')
          .where('aggregate_type', '=', 'project')
          .executeTakeFirst(),
      )
    try {
      const until = Date.now() + 8000
      while ((!worker.errors.length || !(await delivered())) && Date.now() < until) await wait(50)
      assert.ok(await delivered())
      assert.ok(worker.errors.length)
      for (const line of worker.errors) {
        const { time, trace_id, correlation_id, duration_ms, ...event } = JSON.parse(line)
        assert.ok(Number.isFinite(Date.parse(time)))
        assert.match(trace_id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
        assert.equal(correlation_id, trace_id)
        assert.ok(Number.isFinite(duration_ms) && duration_ms >= 0)
        assert.deepEqual(event, { severity: 'ERROR', operation: 'worker.jobs', result: 'ERROR' })
      }
    } finally {
      await stop()
    }
  })

  test('A2-01 Q1-01 Q1-05: production entry points serve readiness and process committed events', async (t) => {
    const cluster = await temporaryDatabase()
    t.after(cluster.close)
    await seedSmoke(cluster.db, cluster.config, randomUUID())
    await seedProjects(cluster.db, cluster.config)
    const reservation = createServer()
    const port = await listen(reservation)
    reservation.close()
    await once(reservation, 'close')
    const stopApi = await start('api', cluster.config.DATABASE_URL, port)
    try {
      const response = await fetch('http://' + host + ':' + port + '/health/ready', {
        signal: AbortSignal.timeout(5000),
      })
      assert.equal(response.status, 200)
      await response.text()
    } finally {
      await stopApi()
    }
    const count = () =>
      withTenant(
        cluster.db,
        smoke.north,
        async (tx) =>
          (
            await tx
              .selectFrom('event_journal')
              .select('event_id')
              .where('aggregate_type', '=', 'project')
              .execute()
          ).length,
      )
    assert.equal(await count(), 0)
    const stopWorker = await start('worker', cluster.config.DATABASE_URL, port)
    try {
      const until = Date.now() + 8000
      while (!(await count()) && Date.now() < until) await wait(50)
      assert.ok((await count()) > 0, 'Worker must persist the actual project event')
    } finally {
      await stopWorker()
    }
  })

  test('A2-01 B1-01: local mail is private, replay-safe and never enabled outside local profiles', async (t) => {
    const cluster = await temporaryDatabase()
    t.after(cluster.close)
    const config = { ...cluster.config, MAIL_MODE: 'file' as const }
    assert.throws(() => createMailer({ ...config, local: false }), /restricted to local/)
    const send = createMailer(config)
    const directory = await mkdtemp(join(tmpdir(), 'kontur-file-mail-'))
    const previous = process.cwd()
    const mail = join(directory, '.local', 'test-mail')
    const message = { id: randomUUID(), to: 'recipient@north.test', subject: 'Local', text: 'Original' }
    const path = join(mail, message.id + '.json')
    // Each test file has its own process. Restore its working directory before running more tests.
    process.chdir(directory)
    try {
      await assert.rejects(send({ ...message, id: '../other' }), /Invalid local mail id/)
      await send(message)
      await send({ ...message, text: 'Repeated' })
      assert.deepEqual(await readdir(mail), [message.id + '.json'])
      assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), message)
      if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600)
    } finally {
      process.chdir(previous)
      for (const file of [path, mail, join(directory, '.local'), directory]) {
        await (file === path ? unlink(file) : rmdir(file)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
      }
    }
  })

  test('B1-01 Q1-08: SMTP delivers a stable Message-ID to an isolated loopback receiver and reports rejections', async (t) => {
    const cluster = await temporaryDatabase()
    t.after(cluster.close)
    const accepted: string[] = []
    const rejected = 'reject@north.test'
    const smtp = createServer((socket) => {
      let data = false
      const lines = createInterface({ input: socket, crlfDelay: Infinity })
      socket.write('220 local.test ready\r\n')
      lines.on('line', (line) => {
        if (data) {
          if (line === '.') {
            data = false
            socket.write('250 queued\r\n')
          } else accepted.push(line)
        } else if (line === 'DATA') {
          data = true
          socket.write('354 Start mail input\r\n')
        } else if (line === 'QUIT') socket.end('221 Closing\r\n')
        else if (line.startsWith('RCPT TO:') && line.includes(rejected))
          socket.write('550 Recipient rejected\r\n')
        else socket.write('250 OK\r\n')
      })
    })
    const port = await listen(smtp)
    t.after(async () => {
      smtp.close()
      await once(smtp, 'close')
    })
    const send = createMailer({
      ...cluster.config,
      MAIL_MODE: 'smtp',
      SMTP_HOST: host,
      SMTP_PORT: port,
      MAIL_FROM: 'noreply@north.test',
      SMTP_USER: undefined,
      SMTP_PASSWORD: undefined,
    })
    const id = randomUUID()
    await send({ id, to: 'member@north.test', subject: 'Welcome', text: 'Local test only' })
    assert.ok(accepted.includes('Message-ID: <' + id + '@north.test>'))
    assert.ok(accepted.includes('To: member@north.test'))
    assert.ok(accepted.includes('Local test only'))
    await assert.rejects(
      send({ id: randomUUID(), to: rejected, subject: 'No delivery', text: 'Must not arrive' }),
      { responseCode: 550 },
    )
    assert.ok(!accepted.includes('Must not arrive'))
  })
}
