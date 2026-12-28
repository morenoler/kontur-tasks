import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summarizeRestore } from '../../scripts/release/evidence.js'
import { checkoutFacts, finishedCheckout } from '../../scripts/checkout.js'
import { recoveryObservation, recoveryResult } from '../../scripts/restore-reporter.js'

const snapshot = {
  snapshot_at: '2026-12-28T01:22:33.000Z',
  rpo_ms: 831,
  rto_ms: 4859,
  objects: 2,
  bytes: 4098,
  tables: 254,
  repeated_external_attempts: 0,
}

test('Q1-06 Q3-06: recovery diagnostics include only verified numeric measurements and no console text', () => {
  assert.deepEqual(recoveryObservation(JSON.stringify(snapshot)), snapshot)
  for (const other of [
    'private diagnostic',
    '{}',
    '{',
    JSON.stringify({ ...snapshot, url: 'private' }),
    JSON.stringify({ ...snapshot, repeated_external_attempts: 1 }),
    JSON.stringify({ ...snapshot, objects: 0 }),
    JSON.stringify({ ...snapshot, rto_ms: -1 }),
  ])
    assert.equal(recoveryObservation(other), undefined)
  const run = { success: true, passed: 3, metrics: snapshot }
  assert.ok(recoveryResult.safeParse(run).success)
  for (const patch of [{ passed: 2 }, { success: false }, { metrics: null }, { secret: 'value' }]) {
    assert.equal(recoveryResult.safeParse({ ...run, ...patch }).success, false)
  }
})

test('Q3-06: unversioned sources and mid-run checkout changes cannot pass for a clean revision', () => {
  const clean = { revision: 'b'.repeat(40), dirty: false }
  const dirty = { ...clean, dirty: true }
  const unknown = { revision: null, dirty: null }
  assert.deepEqual(checkoutFacts('tests/unit'), unknown)
  assert.deepEqual(finishedCheckout(unknown, unknown), unknown)
  assert.deepEqual(finishedCheckout(clean, clean), clean)
  assert.deepEqual(finishedCheckout(dirty, clean), dirty)
  assert.deepEqual(finishedCheckout(clean, dirty), dirty)
  assert.deepEqual(finishedCheckout(clean, { revision: 'd'.repeat(40), dirty: false }), {
    revision: null,
    dirty: true,
  })
})

test('Q1-06 Q3-06: logical recovery evidence is bound to the measured interval and clean revision', () => {
  const data = {
    success: true,
    revision: 'd'.repeat(40),
    dirty: false,
    started_at: '2026-12-28T01:22:30.000Z',
    finished_at: '2026-12-28T01:22:40.000Z',
    passed: 3,
    metrics: snapshot,
  }
  const summary = summarizeRestore(data)
  assert.equal(summary.rto_ms, snapshot.rto_ms)
  assert.equal(summary.revision, data.revision)
  for (const change of [
    { started_at: data.finished_at },
    { dirty: true },
    { success: false },
    { revision: null },
    { password: 'secret-test' },
    { metrics: { ...snapshot, snapshot_at: '2026-12-28T01:22:41.000Z' } },
    { metrics: { ...snapshot, rpo_ms: 9500 } },
  ])
    assert.throws(
      () => summarizeRestore({ ...data, ...change }),
      (e: unknown) => e instanceof Error && !e.message.includes('secret-test'),
    )
})
