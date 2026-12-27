import { sql } from 'kysely'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from '../../apps/api/src/server.js'
import { temporaryDatabase } from '../fixtures/database.js'
import { Telemetry } from '../../packages/adapters/src/observability.js'

test('Q1-01 Q1-05 AC-Q1-01: clean boot, migration twice, live process during database outage and automatic recovery', async (t) => {
  const cluster = await temporaryDatabase(false)
  t.after(cluster.close)
  const records: string[] = []
  const { app, server } = await createServer({
    ...cluster,
    staticRoot: false,
    telemetry: new Telemetry((line) => records.push(line)),
  })
  const probe = (name: string) => server.inject({ method: 'GET', url: '/health/' + name })
  try {
    assert.equal((await probe('live')).statusCode, 200)
    assert.equal((await probe('ready')).statusCode, 503)
    assert.ok((await cluster.upgrade()).length > 0)
    assert.deepEqual(await cluster.upgrade(), [])
    assert.deepEqual((await probe('ready')).json(), { status: 'ready' })
    await cluster.setAvailable(false)
    const offline = await probe('ready')
    assert.equal(offline.statusCode, 503)
    assert.equal(offline.json().code, 'DEPENDENCY_UNAVAILABLE')
    assert.equal(offline.headers['retry-after'], '3')
    assert.doesNotMatch(offline.body, /postgres|kontur|password|stack|secret|select/i)
    assert.deepEqual((await probe('live')).json(), { status: 'live' })
    await cluster.setAvailable(true)
    assert.equal((await probe('ready')).statusCode, 200)
    const denied = await server.inject({ method: 'GET', url: '/metrics' })
    assert.equal(denied.statusCode, 404)
    const ok = await server.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer ' + cluster.config.METRICS_TOKEN },
    })
    assert.equal(ok.statusCode, 200)
    assert.ok(records.length >= 6)
    assert.ok(!records.join('').includes(cluster.config.METRICS_TOKEN))
  } finally {
    await app.close()
  }
})

test('Q1-01 AC-Q1-01: an active query fails safely if PostgreSQL disconnects a leased client', async (t) => {
  const cluster = await temporaryDatabase()
  t.after(cluster.close)
  const { db, manager, config } = cluster
  const running = sql`SELECT pg_sleep(20)`.execute(db)
  const failed = assert.rejects(running, /terminat|closed|reset/i)
  const database = new URL(config.DATABASE_URL).pathname.slice(1)
  let started = false
  for (let i = 0; i < 100 && !started; i++) {
    const check = await manager.query(
      "SELECT 1 FROM pg_stat_activity WHERE datname=$1 AND state='active' AND query LIKE '%pg_sleep%'",
      [database],
    )
    started = check.rows.length > 0
    if (!started) await wait(10)
  }
  assert.ok(started)
  await cluster.setAvailable(false)
  await failed
  await cluster.setAvailable(true)
  assert.equal((await sql<{ ok: number }>`SELECT 1 AS ok`.execute(db)).rows[0]!.ok, 1)
})
