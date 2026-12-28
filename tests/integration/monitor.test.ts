import assert from 'node:assert/strict'
import { execFile, fork } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { sql } from 'kysely'
import { withTenant } from '../../packages/db/src/index.js'
import { ServiceMonitor, collectMetrics, recordBackupResult } from '../../packages/adapters/src/monitor.js'
import type { Message } from '../../packages/adapters/src/mail.js'
import { temporaryMonitor } from '../fixtures/monitor-directory.js'

async function startWorker(database: string, lines: string[]) {
  const child = fork(fileURLToPath(import.meta.url), ['worker'], {
    execArgv: ['--import', 'tsx'],
    env: { ...process.env, DATABASE_URL: database, MAIL_MODE: 'file' },
    silent: true,
  })
  const finished = once(child, 'exit')
  const timer = setTimeout(() => child.kill(), 160000)
  const output = createInterface({ input: child.stdout! })
  const errors = createInterface({ input: child.stderr! })
  errors.on('line', (line: string) => lines.push(line))
  try {
    await new Promise<void>((ready, reject) => {
      output.on('line', (line: string) => {
        lines.push(line)
        if (line.startsWith('{')) {
          const entry = JSON.parse(line)
          if (entry.operation === 'worker.readiness' && entry.ready === true) ready()
        }
      })
      output.on('close', () => reject(new Error('Процесс не подтвердил готовность')))
    })
  } catch (error) {
    clearTimeout(timer)
    child.kill()
    await finished
    throw error
  }
  return async () => {
    try {
      if (child.connected) child.send('stop')
      const [code] = await finished
      assert.equal(code, 0, 'Ожидалось штатное завершение обработчика')
    } finally {
      clearTimeout(timer)
    }
  }
}

// На Windows дочерний процесс сам обрабатывает SIGTERM, полученный
// через внутренний канал IPC. Проверяется обычный путь остановки сервиса.
if (process.send && process.argv[2] === 'worker') {
  process.once('message', () => process.emit('SIGTERM', 'SIGTERM'))
  await import('../../apps/worker/src/main.js')
} else {
  test('Q1-05 Q1-06: ошибки команды резервного копирования доходят до независимого процесса мониторинга', async (t) => {
    const { apiFixture } = await import('../fixtures/api.js')
    const { server, config } = await apiFixture(t, { seed: false })
    const directory = await temporaryMonitor(t)
    const origin = await server.listen({ host: '127.0.0.1', port: 0 })
    const env = {
      ...process.env,
      DATABASE_URL: config.DATABASE_URL,
      DATABASE_ADMIN_URL: '',
      BACKUP_KEY_BASE64: '',
      MONITOR_DIR: directory,
      MONITOR_EMAIL: '',
      MONITOR_METRICS_ORIGIN: origin,
    }
    const run = (script: string, arg: string) =>
      promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/' + script + '.ts', arg], {
        env,
        windowsHide: true,
        timeout: 30000,
      })
    for (let i = 0; i < 2; i++)
      await assert.rejects(run('backup', join(directory, 'empty-' + i)), (error: unknown) => {
        if (!(error instanceof Error) || !('stderr' in error)) return false
        return String(error.stderr).includes('INVALID_CONFIG')
      })
    assert.equal(await readFile(join(directory, 'backups'), 'ascii'), 'FF')
    const alarm = JSON.parse((await run('monitor', '--once')).stdout)
    assert.equal(alarm.code, 'BACKUP_FAILURES')
    assert.equal(alarm.result, 'ALERT')
    assert.equal((await run('monitor', '--once')).stdout.trim(), '')
    await recordBackupResult(true, directory)
    const done = JSON.parse((await run('monitor', '--once')).stdout)
    assert.equal(done.code, 'BACKUP_FAILURES')
    assert.equal(done.result, 'RESOLVED')
  })

  test('AC-Q1-03 Q1-05 A2-08: после остановки worker накоплена тысяча событий, очередь разгружается без дублей, тревога снимается', async (t) => {
    const { apiFixture } = await import('../fixtures/api.js')
    const { server, db, config, logs } = await apiFixture(t, { seed: false })
    const origin = await server.listen({ host: '127.0.0.1', port: 0 })
    const directory = await temporaryMonitor(t)
    const tenant = randomUUID()
    await db
      .insertInto('tenants')
      .values({ id: tenant, name: 'Закрытая компания', slug: 'recovery' })
      .execute()
    const worker: string[] = [],
      monitor: string[] = [],
      mail: Message[] = []
    const stop = await startWorker(config.DATABASE_URL, worker)
    await stop()
    const recipient = 'duty-private@example.test'
    const payload = {
      summary: 'Секретные данные заявки',
      token: 'hidden-token-' + randomUUID(),
      file: 'конфиденциальная-ведомость.pdf',
      email: 'recipient-private@example.test',
    }
    await withTenant(db, tenant, (tx) =>
      sql`WITH queued AS (
       INSERT INTO public.outbox_events (tenant_id,aggregate_type,aggregate_id,aggregate_version,event_type,correlation_id,payload,occurred_at)
       SELECT ${tenant}::uuid,'issue',gen_random_uuid(),1,'recovery.probe',gen_random_uuid(),${JSON.stringify(payload)}::jsonb,clock_timestamp()-interval '121 seconds'
       FROM generate_series(1,1000)
       RETURNING id,tenant_id
    ) INSERT INTO public.deliveries(tenant_id,event_id,consumer)
      SELECT tenant_id,id,'journal' FROM queued`.execute(tx),
    )
    const metrics = () => collectMetrics(origin, config.METRICS_TOKEN)
    await assert.rejects(collectMetrics(origin, 'wrong-' + randomUUID()))
    const options = {
      directory,
      metrics,
      write: (line: string) => monitor.push(line),
      mail: {
        to: recipient,
        send: async (m: Message) => {
          mail.push(m)
        },
      },
    }
    const observer = await ServiceMonitor.open(options)
    const initial = await metrics()
    assert.match(initial, /^kontur_queue_depth 1000$/m)
    // Изменяем только показания часов планировщика. Каждый опрос проходит
    // через настоящий HTTP-обработчик и актуальную очередь PostgreSQL.
    const now = Date.now()
    const at = (step: number) => new Date(now + step * 30000)
    for (let i = 0; i < 10; i++) await observer.poll(at(i))
    assert.equal(mail.length, 0)
    await observer.poll(at(10))
    await observer.poll(at(11))
    assert.equal(mail.length, 1)
    assert.equal(mail[0]!.to, recipient)
    assert.match(mail[0]!.text, /Тревога · QUEUE_LAG/)
    const verify = async () => {
      const snapshot = await withTenant(db, tenant, (tx) =>
        sql<{
          finished: number
          processed: number
          journal: number
          unique_events: number
          last_position: number
        }>`SELECT
        (SELECT count(*)::int FROM public.deliveries WHERE state='SUCCEEDED') AS finished,
        (SELECT count(*)::int FROM public.processed_events WHERE consumer='journal') AS processed,
        count(*)::int AS journal, count(DISTINCT event_id)::int AS unique_events, max(position)::int AS last_position
        FROM public.event_journal`.execute(tx),
      )
      assert.deepEqual(snapshot.rows[0], {
        finished: 1000,
        processed: 1000,
        journal: 1000,
        unique_events: 1000,
        last_position: 1000,
      })
    }
    const restored = await startWorker(config.DATABASE_URL, worker)
    const waitForQueue = async () => {
      const until = Date.now() + 140000
      while (Date.now() < until) {
        const unfinished = await withTenant(db, tenant, (tx) =>
          tx.selectFrom('deliveries').select('id').where('state', '!=', 'SUCCEEDED').executeTakeFirst(),
        )
        if (!unfinished) return
        await wait(125)
      }
      assert.fail('Очередь не разгрузилась за отведённое время')
    }
    try {
      await waitForQueue()
      await verify()
      // Повторная доставка ранее подтверждённых эффектов после истечения аренды.
      await withTenant(db, tenant, (tx) =>
        sql`UPDATE public.deliveries SET state='PROCESSING',lease_until=clock_timestamp()-interval '1 second',lease_token=gen_random_uuid()
        WHERE id IN (SELECT id FROM public.deliveries ORDER BY id LIMIT 20)`.execute(tx),
      )
      await waitForQueue()
      await verify()
    } finally {
      await restored()
    }
    const next = await ServiceMonitor.open(options)
    await next.poll(at(12))
    await next.poll(at(13))
    assert.match(await metrics(), /^kontur_queue_depth 0$/m)
    assert.equal(mail.length, 2)
    assert.match(mail[1]!.text, /Тревога снята · QUEUE_LAG/)
    assert.deepEqual(
      monitor.map((line) => JSON.parse(line).result),
      ['ALERT', 'RESOLVED'],
    )
    const records = worker.filter((line) => line.startsWith('{')).map((line) => JSON.parse(line))
    assert.equal(records.filter((r) => r.operation === 'worker.readiness' && r.ready).length, 2)
    assert.equal(
      records.filter((r) => r.operation === 'worker.cycle').reduce((n, r) => n + r.processed, 0),
      1020,
    )
    for (const record of [...records, ...monitor.map((line) => JSON.parse(line))]) {
      assert.ok(Number.isFinite(Date.parse(record.time)))
      assert.equal(record.correlation_id, record.trace_id)
      assert.ok(record.duration_ms >= 0)
      assert.match(record.trace_id, /^[0-9a-f-]{36}$/)
    }
    const output = JSON.stringify([worker, monitor, logs, initial])
    for (const confidential of [
      ...Object.values(payload),
      recipient,
      config.METRICS_TOKEN,
      config.SESSION_SECRET,
      config.DATABASE_URL,
      tenant,
      'Закрытая компания',
    ]) {
      assert.ok(!output.includes(confidential), 'Обнаружено закрытое значение в журнале или метках')
    }
  })
}
