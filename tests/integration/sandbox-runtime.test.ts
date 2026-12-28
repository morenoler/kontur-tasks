import { test } from 'node:test'
import { once } from 'node:events'
import { fork } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { withTenant } from '../../packages/db/src/index.js'
import { readConfig } from '../../packages/adapters/src/config.js'
import { Telemetry } from '../../packages/adapters/src/observability.js'
import { emitEvent } from '../../packages/domain/src/events.js'
import { createServer } from '../../apps/api/src/server.js'
import { temporaryDatabase } from '../fixtures/database.js'
import { temporaryObjects } from '../fixtures/objects.js'
import { Browser } from '../fixtures/api.js'
import { prepareSandboxStorage, provisionSandbox, sandboxModules } from '../../scripts/sandbox-start.js'

test('X3-04: независимая БД, хранилище с версиями и запуск обработчика без внешней доставки', async (t) => {
  const f = await temporaryDatabase()
  t.after(f.close)
  const files = await temporaryObjects(f.config)
  t.after(files.close)
  const secret = () => randomBytes(32).toString('hex')
  const env = {
    ...process.env,
    DATABASE_URL: f.config.DATABASE_URL,
    SANDBOX_ENABLED: 'true',
    RELEASE_CHANNEL: 'preview',
    SESSION_SECRET: secret(),
    METRICS_TOKEN: secret(),
    S3_BUCKET: files.config.S3_BUCKET,
    S3_ENDPOINT: files.config.S3_ENDPOINT,
    S3_ACCESS_KEY: files.config.S3_ACCESS_KEY,
    S3_SECRET_KEY: files.config.S3_SECRET_KEY,
    MAIL_MODE: 'file',
    SMTP_USER: undefined,
    SMTP_PASSWORD: undefined,
    VAPID_PRIVATE_KEY: undefined,
    VAPID_PUBLIC_KEY: undefined,
    IDENTITY_REALMS: undefined,
    INTEGRATION_MASTER_KEY: undefined,
    INTEGRATION_ALLOWED_HOSTS: '',
  }
  const config = readConfig(env)
  await prepareSandboxStorage(config)
  const modules = sandboxModules('FILES,FORMS,GOALS,SANDBOX,AUTOMATION,REPORTS')
  const password = secret()
  assert.equal(await provisionSandbox(f.db, config, password, modules), true)
  assert.equal(await provisionSandbox(f.db, config, secret(), modules), false)
  const { app, server } = await createServer({
    ...f,
    config,
    staticRoot: false,
    telemetry: new Telemetry(() => {}),
  })
  t.after(() => app.close())
  const owner = await new Browser(server, config.WEB_ORIGIN).login('owner@sandbox.invalid', password)
  const tenant = (
    await f.db.selectFrom('tenants').select('id').where('slug', '=', 'sandbox').executeTakeFirstOrThrow()
  ).id
  owner.tenant = tenant
  const settings = await owner.send('/features')
  assert.deepEqual(settings.json().modules, modules)
  assert.equal(settings.json().sandbox, true)
  const projects = await owner.send('/projects')
  assert.equal(projects.json().data[0]?.key, 'CHECK')
  const external = [
    'webhook-send',
    'sheet-write',
    'notice-email',
    'notice-push',
    'provider-action',
    'digest-email',
  ]
  const event = await withTenant(f.db, tenant, (tx) =>
    emitEvent(
      tx,
      {
        tenant_id: tenant,
        actor_id: null,
        aggregate_type: 'test',
        aggregate_id: randomUUID(),
        aggregate_version: 1,
        event_type: 'test.sandbox',
        correlation_id: randomUUID(),
      },
      ['journal', ...external],
    ),
  )
  const child = fork(fileURLToPath(new URL('../fixtures/sandbox-worker.ts', import.meta.url)), [], {
    env,
    execArgv: ['--import', 'tsx'],
    silent: true,
  })
  const done = once(child, 'exit')
  const timer = setTimeout(() => child.kill(), 60000)
  try {
    const rows = () =>
      withTenant(f.db, tenant, (tx) =>
        tx
          .selectFrom('deliveries')
          .select(['consumer', 'state', 'attempt'])
          .where('event_id', '=', event)
          .execute(),
      )
    const deadline = Date.now() + 40000
    let current = await rows()
    while (
      !current.some((r) => r.consumer === 'journal' && r.state === 'SUCCEEDED') &&
      Date.now() < deadline &&
      child.exitCode === null
    ) {
      await delay(100)
      current = await rows()
    }
    assert.ok(current.some((r) => r.consumer === 'journal' && r.state === 'SUCCEEDED'))
    const queued = current.filter((row) => row.consumer !== 'journal')
    assert.deepEqual(queued.map((q) => q.consumer).sort(), external.sort())
    assert.ok(queued.every((q) => q.state === 'PENDING' && Number(q.attempt) === 0))
  } finally {
    if (child.connected) child.send('stop')
    const [exit] = await done
    clearTimeout(timer)
    assert.equal(exit, 0)
  }
})
