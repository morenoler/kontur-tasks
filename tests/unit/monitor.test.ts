import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import type { Message } from '../../packages/adapters/src/mail.js'
import {
  ServiceMonitor,
  collectMetrics,
  monitorDirectory,
  recordBackupResult,
} from '../../packages/adapters/src/monitor.js'
import { temporaryMonitor } from '../fixtures/monitor-directory.js'
import { logWorker } from '../../apps/worker/src/worker-log.js'

test('Q1-05: журнал обработчика содержит только безопасные поля результата и идентификатор трассировки', (t) => {
  const records: string[] = []
  const capture = (line: string) => {
    records.push(line)
  }
  t.mock.method(console, 'log', capture)
  t.mock.method(console, 'warn', capture)
  const start = performance.now()
  logWorker(start, { operation: 'worker.readiness', ready: false })
  logWorker(start, { operation: 'worker.readiness', ready: true })
  logWorker(start, { operation: 'worker.jobs', processed: 12 })
  const error = { operation: 'worker.cycle' as const, body: 'секретное тело' }
  logWorker(start, error)
  assert.deepEqual(
    records.map((s) => JSON.parse(s).result),
    ['NOT_READY', 'SUCCESS', 'SUCCESS', 'ERROR'],
  )
  assert.ok(!JSON.stringify(records).includes(error.body))
})

function instant(seconds: number) {
  return new Date(Date.UTC(2027, 1, 1) + seconds * 1000)
}
function metrics(normal = 0, errors = 0, oldest = 0) {
  return [
    ...[0, normal, 0, 0, errors].map(
      (v, i) => 'kontur_http_requests_total{status_class="' + (i + 1) + 'xx"} ' + v,
    ),
    'kontur_queue_depth ' + (oldest ? 5 : 0),
    'kontur_queue_oldest_age_seconds ' + oldest,
  ].join('\n')
}

async function setup(t: TestContext) {
  const directory = await temporaryMonitor(t)
  const log: string[] = [],
    mail: Message[] = []
  let body = metrics()
  const to = 'private-inbox@example.test'
  const options = {
    directory,
    metrics: async () => body,
    write: (line: string) => log.push(line),
    mail: {
      to,
      send: async (m: Message) => {
        mail.push(m)
      },
    },
  }
  const engine = await ServiceMonitor.open(options)
  const poll = async (seconds: number, output = metrics()) => {
    body = output
    await engine.poll(instant(seconds))
  }
  const messages = () =>
    log
      .map((line) => JSON.parse(line))
      .filter((m) => m.operation === 'monitor.alert')
      .map((m) => m.code + ' ' + m.result)
  return { directory, log, mail, options, engine, poll, messages }
}

test('Q1-05: доля ошибок строго выше двух процентов за пять минут, минимум сто запросов и сброс счётчиков', async (t) => {
  const { poll, messages, mail } = await setup(t)
  await poll(0)
  await poll(30, metrics(96, 3))
  assert.equal(mail.length, 0)
  await poll(60, metrics(147, 3))
  assert.equal(mail.length, 0)
  await poll(90, metrics(147, 4))
  assert.deepEqual(messages(), ['HTTP_5XX ALERT'])
  await poll(120, metrics(147, 4))
  await poll(150, metrics(0, 0))
  assert.equal(mail.length, 1)
  await poll(180, metrics(98, 2))
  assert.deepEqual(messages(), ['HTTP_5XX ALERT', 'HTTP_5XX RESOLVED'])
  await poll(210, metrics(98, 3))
  for (let second = 240; second <= 510; second += 30) await poll(second, metrics(98, 3))
  assert.deepEqual(messages(), ['HTTP_5XX ALERT', 'HTTP_5XX RESOLVED', 'HTTP_5XX ALERT', 'HTTP_5XX RESOLVED'])
})

test('Q1-05: краткое превышение, потеря источника и разрыв между замерами не подтверждают непрерывное отставание', async (t) => {
  const { poll, messages, log, mail } = await setup(t)
  const high = metrics(0, 0, 121)
  for (let second = 0; second <= 300; second += 30) await poll(second, metrics(0, 0, 120))
  for (let second = 330; second < 630; second += 30) await poll(second, high)
  await poll(630, high + '\nkontur_queue_depth 8')
  await poll(660, 'недоступно')
  for (let second = 690; second < 990; second += 30) await poll(second, high)
  for (let second = 1050; second < 1350; second += 30) await poll(second, high)
  assert.equal(mail.length, 0)
  await poll(1350, high)
  assert.deepEqual(messages(), ['QUEUE_LAG ALERT'])
  await poll(1380, high.replace('depth 5', 'depth NaN'))
  assert.equal(log.filter((line) => JSON.parse(line).operation === 'monitor.metrics').length, 3)
  assert.equal(mail.length, 1)
  await poll(1410)
  assert.deepEqual(messages(), ['QUEUE_LAG ALERT', 'QUEUE_LAG RESOLVED'])
})

test('Q1-05 Q1-06: две ошибки резервного копирования подряд, один сигнал до проверки копии и отсутствие дублей после перезапуска', async (t) => {
  const { directory, options, poll, mail, messages, log } = await setup(t)
  const record = (verified: boolean) => recordBackupResult(verified, directory)
  await record(false)
  await record(true)
  await record(false)
  await poll(0)
  assert.equal(mail.length, 0)
  await record(false)
  await record(false)
  await poll(30)
  assert.deepEqual(messages(), ['BACKUP_FAILURES ALERT'])
  const restarted = await ServiceMonitor.open(options)
  await restarted.poll(instant(60))
  assert.equal(mail.length, 1)
  await record(true)
  await restarted.poll(instant(90))
  assert.deepEqual(messages(), ['BACKUP_FAILURES ALERT', 'BACKUP_FAILURES RESOLVED'])
  await writeFile(join(directory, 'backups'), 'X')
  await restarted.poll(instant(120))
  assert.equal(JSON.parse(log.at(-1)!).operation, 'monitor.backups')
  assert.equal(mail.length, 2)
  assert.ok(!JSON.stringify(log).includes(options.mail.to))
})

test('Q1-05: сбой почтового адаптера сохраняет уведомления с тем же идентификатором, без утечки адреса и текста ошибки', async (t) => {
  const { options, mail, directory, log, messages } = await setup(t)
  const to = options.mail.to
  const secret = 'секретный ответ почтового сервера'
  const engine = await ServiceMonitor.open({
    ...options,
    mail: {
      to,
      send: async () => {
        throw new Error(to + ' ' + secret)
      },
    },
  })
  for (const ok of [false, false, true]) await recordBackupResult(ok, directory)
  await engine.poll(instant(0))
  const state = await readFile(join(directory, 'state.json'), 'utf8')
  assert.equal(JSON.parse(state).pending.length, 2)
  assert.equal(JSON.parse(log.at(-1)!).operation, 'monitor.delivery')
  assert.ok(!state.includes(to))
  assert.ok(!JSON.stringify(log).includes(secret))
  assert.ok(!JSON.stringify(log).includes(to))
  const restarted = await ServiceMonitor.open(options)
  await restarted.poll(instant(30))
  assert.equal(mail.length, 2)
  assert.equal(mail[0]!.id, JSON.parse(state).pending[0].id)
  assert.deepEqual(messages(), ['BACKUP_FAILURES ALERT', 'BACKUP_FAILURES RESOLVED'])
  await restarted.poll(instant(60))
  assert.equal(mail.length, 2)
  await writeFile(join(directory, 'state.json'), '{')
  await assert.rejects(ServiceMonitor.open(options), /состояние мониторинга/)
})

test('Q1-05: недоверенные источники и ошибочные адреса отклоняются до вызова внешних сервисов', async (t) => {
  const { directory, options } = await setup(t)
  await assert.rejects(
    ServiceMonitor.open({ ...options, mail: { ...options.mail, to: 'неверно' } }),
    /MONITOR_EMAIL/,
  )
  for (const origin of [
    'http://example.test',
    'https://user:password@example.test',
    'https://example.test/path',
    'file:///host',
  ]) {
    await assert.rejects(collectMetrics(origin, 'unused-token'), /Недопустимый адрес/)
  }
  assert.equal(monitorDirectory({ MONITOR_DIR: directory }), directory)
  assert.equal(monitorDirectory({ NODE_ENV: 'test' }), join('.local', 'test-monitor'))
  assert.equal(monitorDirectory({}), join('.local', 'monitor'))
})
