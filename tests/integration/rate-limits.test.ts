import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { sql } from 'kysely'
import { temporaryDatabase } from '../fixtures/database.js'
import { createDb, withTenant } from '../../packages/db/src/index.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { asMember } from '../../packages/domain/src/context.js'
import { Problem } from '../../packages/domain/src/errors.js'
import { consumeLimit, getLimits, setLimits } from '../../packages/domain/src/rate-limits.js'

const { db, config, close } = await temporaryDatabase()
const otherNode = createDb(config.DATABASE_URL)
const { north, south, anna, ivan, owner, elena, pavel } = smoke
const subject = (user_id: string, tenant_id: string = north) => ({
  user_id,
  tenant_id,
  trace_id: randomUUID(),
})
const admin = subject(anna)

before(async () => {
  await seedSmoke(db, config, randomUUID())
})
after(async () => {
  await otherNode.destroy()
  await close()
})

function update(patch: Parameters<typeof setLimits>[2], version?: number) {
  return asMember(db, admin, (tx, ctx) => setLimits(tx, ctx, patch, version))
}
function configure(patch: Parameters<typeof setLimits>[2]) {
  return asMember(db, admin, async (tx, ctx) => setLimits(tx, ctx, patch, (await getLimits(tx, ctx)).version))
}
const limited = (err: unknown) => {
  assert.ok(err instanceof Problem)
  assert.equal(err.status, 429)
  assert.equal(err.code, 'RATE_LIMITED')
  assert.ok(Number.isInteger(err.retry) && err.retry! >= 1 && err.retry! <= 60)
  return true
}

test('Q1-02 tenant defaults, strict fields, manager access, system ceiling, audit and atomic changes', async () => {
  const defaults = { read: 300, write: 60, search: 20, public_form: 10, version: 1 }
  assert.deepEqual(await asMember(db, admin, getLimits), defaults)
  await assert.rejects(asMember(db, subject(ivan), getLimits), { code: 'FORBIDDEN' })
  await assert.rejects(
    asMember(db, subject(ivan), (tx, ctx) => setLimits(tx, ctx, { read: 5 }, 1)),
    { code: 'FORBIDDEN' },
  )
  await assert.rejects(update({ read: 4 }), { code: 'PRECONDITION_REQUIRED' })
  for (const patch of [
    {},
    { write: -1 },
    { read: 0 },
    { search: 1.5 },
    { read: 1501 },
    { write: 301 },
    { search: 101 },
    { public_form: 51 },
    { read: 4, admin: true },
  ]) {
    await assert.rejects(update(patch, 1), { code: 'VALIDATION_ERROR' })
  }
  const ceiling = { read: 1500, write: 300, search: 100, public_form: 50 }
  const expected = { ...ceiling, version: 2 }
  assert.deepEqual(await update(ceiling, 1), expected)
  await assert.rejects(update({ read: 3 }, 1), { code: 'STALE_VERSION' })
  assert.deepEqual(await update({ read: 1500 }, 2), expected)
  assert.deepEqual(await asMember(db, subject(owner, south), getLimits), defaults)
  assert.deepEqual(await asMember(db, subject(owner), getLimits), expected)
  await withTenant(db, north, async (tx) => {
    const log = await tx
      .selectFrom('audit_log')
      .selectAll()
      .where('action', '=', 'rate_limits.updated')
      .execute()
    assert.equal(log.length, 1)
    assert.equal(log[0]!.actor_id, anna)
    assert.deepEqual(log[0]!.changes, { before: defaults, after: expected })
    const events = await tx
      .selectFrom('outbox_events')
      .selectAll()
      .where('aggregate_type', '=', 'rate_limits')
      .execute()
    assert.equal(events.length, 1)
    assert.equal(events[0]!.aggregate_id, log[0]!.target_id)
  })
})

test('Q1-02 concurrent settings updates require a fresh version', async () => {
  const current = await asMember(db, admin, getLimits)
  const results = await Promise.allSettled([
    update({ search: 3 }, current.version),
    update({ search: 5 }, current.version),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const failed = results.find((r) => r.status === 'rejected')
  assert.ok(failed?.reason instanceof Problem)
  assert.equal(failed.reason.code, 'STALE_VERSION')
  assert.equal((await asMember(db, admin, getLimits)).version, current.version + 1)
})

test('Q1-02 two pools racing on first request share one rolling window, isolated by user, tenant and kind', async () => {
  await configure({ read: 3, write: 1, search: 1 })
  const results = await Promise.allSettled(
    Array.from({ length: 18 }, (_, i) => consumeLimit(i % 2 ? db : otherNode, subject(owner), 'read')),
  )
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 3)
  for (const result of results) if (result.status === 'rejected') limited(result.reason)
  await consumeLimit(db, subject(owner, south), 'read')
  await consumeLimit(db, subject(ivan), 'read')
  await consumeLimit(db, subject(owner), 'write')
  await consumeLimit(db, subject(owner), 'search')
  await assert.rejects(consumeLimit(db, subject(owner), 'write'), limited)
  await assert.rejects(consumeLimit(db, subject(owner), 'search'), limited)
  await assert.rejects(consumeLimit(db, subject(pavel), 'read'), { code: 'NOT_FOUND' })
  const rows = await withTenant(db, north, (tx) =>
    tx.selectFrom('rate_windows').select(['user_id', 'kind', 'samples']).execute(),
  )
  assert.equal(rows.filter((row) => row.user_id === owner && row.kind === 'read')[0]?.samples.length, 3)
  assert.equal(rows.filter((row) => row.user_id === pavel).length, 0)
  assert.equal((await db.selectFrom('rate_windows').selectAll().execute()).length, 0)
})

test('Q1-02 an aborted business write remains charged, disabled identities cannot consume quota', async () => {
  await configure({ write: 1 })
  const who = subject(elena)
  await consumeLimit(db, who, 'write')
  await assert.rejects(
    asMember(db, who, async (tx, ctx) => {
      await tx.updateTable('users').set({ name: 'rolled back' }).where('id', '=', ctx.user_id).execute()
      throw new Problem('CONFLICT')
    }),
    { code: 'CONFLICT' },
  )
  await assert.rejects(consumeLimit(otherNode, who, 'write'), limited)
  await withTenant(db, north, (tx) =>
    tx.updateTable('memberships').set({ state: 'DISABLED' }).where('user_id', '=', elena).execute(),
  )
  await assert.rejects(consumeLimit(db, who, 'read'), { code: 'NOT_FOUND' })
})

test('Q1-02 lowering quota waits for enough slots, denied attempts do not extend the window', async () => {
  await configure({ search: 3 })
  const user = subject(ivan)
  await consumeLimit(db, user, 'search')
  const rows = () =>
    withTenant(db, north, (tx) =>
      tx
        .selectFrom('rate_windows')
        .select(['samples', 'version'])
        .where('user_id', '=', ivan)
        .where('kind', '=', 'search')
        .executeTakeFirstOrThrow(),
    )
  const shift = async (seconds: number) => {
    await withTenant(db, north, (tx) =>
      sql`UPDATE public.rate_windows SET samples=ARRAY[
      now()-interval '55 seconds',now()-interval '30 seconds',now()-interval '1 second'
    ]::timestamptz[] WHERE user_id=${ivan}::uuid AND kind='search'`.execute(tx),
    )
    if (seconds)
      await withTenant(db, north, (tx) =>
        sql`UPDATE public.rate_windows SET samples=ARRAY(
      SELECT seen-make_interval(secs=>${seconds}) FROM unnest(samples) AS seen
    ) WHERE user_id=${ivan}::uuid AND kind='search'`.execute(tx),
      )
  }
  await shift(0)
  await configure({ search: 1 })
  const initial = await rows()
  await assert.rejects(consumeLimit(db, user, 'search'), (err) => {
    limited(err)
    assert.ok(err instanceof Problem && err.retry! > 45)
    return true
  })
  assert.deepEqual(await rows(), initial)
  await shift(61)
  await consumeLimit(otherNode, user, 'search')
  assert.equal((await rows()).samples.length, 1)
  await assert.rejects(consumeLimit(db, user, 'search'), limited)
})

test('Q1-02 actual default thresholds and stale administrator context', async () => {
  const who = subject(pavel, south)
  for (const [kind, limit] of [
    ['read', 300],
    ['write', 60],
    ['search', 20],
  ] as const) {
    await consumeLimit(db, who, kind)
    await withTenant(db, south, (tx) =>
      sql`
      UPDATE public.rate_windows SET samples=array_fill(now(),ARRAY[${limit - 1}::integer])
      WHERE user_id=${pavel}::uuid AND kind=${kind}
    `.execute(tx),
    )
    await consumeLimit(db, who, kind)
    await assert.rejects(consumeLimit(db, who, kind), limited)
  }

  await asMember(db, admin, async (tx, ctx) => {
    await tx.updateTable('memberships').set({ role: 'member' }).where('id', '=', ctx.membership_id).execute()
    await assert.rejects(getLimits(tx, ctx), { code: 'CONFLICT' })
    await assert.rejects(setLimits(tx, ctx, { search: 20 }, 1), { code: 'CONFLICT' })
    await tx.updateTable('memberships').set({ role: 'admin' }).where('id', '=', ctx.membership_id).execute()
  })
})
