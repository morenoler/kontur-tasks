import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sql } from 'kysely'
import { smoke } from '../fixtures/api.js'
import { setup, post, step } from '../fixtures/sprints.js'
import { withTenant } from '../../packages/db/src/index.js'
import { purgeIssues } from '../../apps/worker/src/deletions.js'

test('W5-05: one tenant-bound purge erases the whole operation and personal history while reserving keys', async (t) => {
  const { anna, db, child, add } = await setup(t)
  const secret = 'PRIVATE_' + Date.now()
  const root = await add(secret, 5, { description: secret, labels: ['label'], assignee_id: smoke.ivan })
  const dependent = await add(secret + 'child', null, { type_id: child, parent_id: root.id })
  const url = '/issues/' + root.id
  const next = await step(anna, root, 'DOING')
  const reply = await anna.send(url + '/comments', post({ body: secret, visibility: 'SHARED' }))
  assert.equal(reply.statusCode, 201, reply.body)
  const current = (await anna.send(url)).json()
  assert.ok(current.version >= next.version)
  const deleted = await anna.send(url, { method: 'DELETE', version: current.version })
  assert.equal(deleted.statusCode, 200, deleted.body)
  assert.equal(await purgeIssues(db), 0)
  await assert.rejects(
    withTenant(db, smoke.north, (tx) =>
      sql`select public.apply_issue_purge(${smoke.north},${root.id},now(),array[${root.key}])`.execute(tx),
    ),
    { code: '42501' },
  )
  await withTenant(db, smoke.north, (tx) =>
    sql`update public.issues set deleted_at=clock_timestamp()-interval '720 hours' where trash_operation_id=${deleted.json().operation_id}`.execute(
      tx,
    ),
  )
  assert.equal(
    (await Promise.all([purgeIssues(db), purgeIssues(db)])).reduce((a, b) => a + b),
    2,
  )
  assert.equal(await purgeIssues(db), 0)
  const ids = [root.id, dependent.id]
  await withTenant(db, smoke.north, async (tx) => {
    const { rows } = await sql<{
      n: number
      keys: number
      changes: number
      transitions: number
      content: number
      actors: number
    }>`select
   (select count(*)::int from public.issue_purges where id=any(${ids}::uuid[])) n,
   (select count(*)::int from public.issue_keys where issue_id=any(${ids}::uuid[])) keys,
   (select count(*)::int from public.issue_changes where issue_id=any(${ids}::uuid[])) changes,
   (select count(*)::int from public.purged_transitions) transitions,
   (select count(*)::int from (
      select summary||description body from public.issues union all
      select body from public.comments union all select response_body::text from public.idempotency_records union all
      select changes::text from public.audit_log union all select payload::text from public.outbox_events
    ) all_content where strpos(body,${secret})>0) content,
    (select count(*)::int from public.outbox_events where aggregate_id=any(${ids}::uuid[]) and actor_id is not null) actors`.execute(
      tx,
    )
    assert.deepEqual(rows[0], { n: 2, keys: 2, changes: 0, transitions: 1, content: 0, actors: 0 })
    const tombstones = await tx.selectFrom('issues').selectAll().where('id', 'in', ids).execute()
    assert.equal(tombstones.length, 2)
    for (const row of tombstones) {
      assert.ok(row.purged_at)
      assert.equal(row.creator_id, null)
      assert.equal(row.assignee_id, null)
      assert.equal(row.reporter_id, null)
      assert.equal(row.summary, '—')
      assert.ok(!row.search_document.includes('private'))
    }
  })
  await assert.rejects(
    withTenant(db, smoke.north, (tx) =>
      tx.updateTable('issues').set({ deleted_at: null, purged_at: null }).where('id', '=', root.id).execute(),
    ),
    { code: '23514' },
  )
  assert.equal((await anna.send(url)).statusCode, 404)
  assert.equal(
    (await anna.send(url + '/restore', post(undefined, deleted.json().version + 1))).statusCode,
    404,
  )
  const fresh = await add('Следующая')
  assert.notEqual(fresh.key, root.key)
  assert.notEqual(fresh.key, dependent.key)
})
