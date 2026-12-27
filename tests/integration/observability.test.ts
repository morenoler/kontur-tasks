import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Telemetry } from '../../packages/adapters/src/observability.js'
import { withTenant } from '../../packages/db/src/index.js'
import { temporaryDatabase } from '../fixtures/database.js'

function metric(output: string, key: string): number {
  const matching = output.split('\n').filter((line) => line.startsWith(key + ' '))
  assert.equal(matching.length, 1, key)
  return Number(matching[0]!.slice(key.length + 1))
}

test('Q1-05 A2-04: queue metrics combine active tenants under RLS without identifying data', async (t) => {
  const cluster = await temporaryDatabase()
  t.after(cluster.close)
  const { db } = cluster
  const telemetry = new Telemetry(() => {})
  const empty = await telemetry.metrics(db)
  assert.equal(metric(empty, 'kontur_queue_depth'), 0)
  assert.equal(metric(empty, 'kontur_queue_oldest_age_seconds'), 0)
  const first = randomUUID()
  const second = randomUUID()
  const disabled = randomUUID()
  await db
    .insertInto('tenants')
    .values([
      { id: first, name: 'Private First', slug: 'first' },
      { id: second, name: 'Private Second', slug: 'second' },
      { id: disabled, name: 'Inactive', slug: 'disabled', state: 'DISABLED' },
    ])
    .execute()

  const cases = [
    [first, 'PENDING', 300],
    [first, 'PROCESSING', 15],
    [second, 'PENDING', 60],
    [first, 'SUCCEEDED', 7200],
    [second, 'FAILED', 7200],
    [second, 'UNKNOWN', 7200],
    [disabled, 'PENDING', 7200],
  ] as const
  for (const [tenant_id, state, age] of cases) {
    await withTenant(db, tenant_id, async (tx) => {
      const id = randomUUID()
      await tx
        .insertInto('outbox_events')
        .values({
          id,
          tenant_id,
          aggregate_type: 'issue',
          aggregate_id: randomUUID(),
          aggregate_version: 1,
          event_type: 'IssueOpened',
          correlation_id: randomUUID(),
          payload: { email: 'secret@example.test' },
          occurred_at: new Date(Date.now() - age * 1000),
        })
        .execute()
      await tx
        .insertInto('deliveries')
        .values({
          tenant_id,
          event_id: id,
          consumer: 'secret-worker',
          state,
          next_at: new Date(Date.now() + 60_000),
          lease_until: state === 'PROCESSING' ? new Date(Date.now() - 10_000) : null,
          lease_token: state === 'PROCESSING' ? randomUUID() : null,
        })
        .execute()
    })
  }
  const output = await telemetry.metrics(db)
  assert.equal(metric(output, 'kontur_queue_depth'), 3)
  assert.equal(metric(output, 'kontur_queue_failed'), 1)
  assert.equal(metric(output, 'kontur_queue_unknown'), 1)
  const age = metric(output, 'kontur_queue_oldest_age_seconds')
  assert.ok(age >= 299 && age < 600)
  for (const privateValue of [first, second, disabled, 'Private', 'secret', 'IssueOpened']) {
    assert.ok(!output.includes(privateValue))
  }
  assert.deepEqual(await db.selectFrom('deliveries').select('id').execute(), [])
  for (const tenant of [first, second]) {
    await withTenant(db, tenant, (tx) =>
      tx
        .updateTable('deliveries')
        .set({ state: 'SUCCEEDED', lease_token: null, lease_until: null })
        .where('state', 'in', ['PROCESSING', 'PENDING'])
        .execute(),
    )
  }
  const drained = await telemetry.metrics(db)
  assert.equal(metric(drained, 'kontur_queue_depth'), 0)
  assert.equal(metric(drained, 'kontur_queue_oldest_age_seconds'), 0)
  assert.equal(metric(drained, 'kontur_queue_unknown'), 1)
})

test('Q1-05: HTTP classes, latency buckets, denied requests, imports and integration errors', async (t) => {
  const cluster = await temporaryDatabase()
  t.after(cluster.close)
  const telemetry = new Telemetry(() => {})
  const traceId = randomUUID()
  for (const [status, durationMs] of [
    [200, 125],
    [403, 25],
    [503, 2000],
  ] as const) {
    telemetry.request({ operation: 'readPrivateIssue', status, traceId, correlationId: traceId, durationMs })
  }
  telemetry.importFinished(1250)
  telemetry.integrationError()
  const output = await telemetry.metrics(cluster.db)
  assert.equal(metric(output, 'kontur_http_requests_total{status_class="5xx"}'), 1)
  assert.equal(metric(output, 'kontur_http_requests_total{status_class="4xx"}'), 1)
  assert.equal(metric(output, 'kontur_http_requests_total{status_class="2xx"}'), 1)
  assert.equal(metric(output, 'kontur_access_denied_total'), 1)
  assert.equal(metric(output, 'kontur_http_request_duration_seconds_bucket{le="0.025"}'), 1)
  assert.equal(metric(output, 'kontur_http_request_duration_seconds_bucket{le="0.5"}'), 2)
  assert.equal(metric(output, 'kontur_http_request_duration_seconds_bucket{le="+Inf"}'), 3)
  assert.equal(metric(output, 'kontur_http_request_duration_seconds_count'), 3)
  assert.equal(metric(output, 'kontur_http_request_duration_seconds_sum'), 2.15)
  assert.equal(metric(output, 'kontur_import_duration_seconds_sum'), 1.25)
  assert.equal(metric(output, 'kontur_integration_errors_total'), 1)
  assert.ok(output.endsWith('\n'))
  assert.ok(!output.includes(traceId) && !output.includes('readPrivateIssue'))
})

test('Q1-05: real PostgreSQL lock contention appears during a wait and clears after rollback', async (t) => {
  const cluster = await temporaryDatabase()
  t.after(cluster.close)
  const { db } = cluster
  const telemetry = new Telemetry(() => {})
  const id = randomUUID()
  await db.insertInto('tenants').values({ id, name: 'Lock', slug: 'lock' }).execute()
  const holder = await db.startTransaction().execute()
  try {
    await holder.selectFrom('tenants').where('id', '=', id).select('id').forUpdate().execute()
    const waiter = db.updateTable('tenants').set({ name: 'After' }).where('id', '=', id).execute()
    try {
      const deadline = Date.now() + 5000
      while (metric(await telemetry.metrics(db), 'kontur_db_locks_waiting') === 0) {
        assert.ok(Date.now() < deadline, 'Missing blocked transaction')
        await delay(20)
      }
    } finally {
      await holder.rollback().execute()
      await waiter
    }
  } finally {
    if (!holder.isRolledBack) await holder.rollback().execute()
  }
  assert.equal(metric(await telemetry.metrics(db), 'kontur_db_locks_waiting'), 0)
})
