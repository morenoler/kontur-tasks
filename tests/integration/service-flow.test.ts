import { test } from 'node:test'
import assert from 'node:assert/strict'
import { serviceFixture } from '../fixtures/service.js'
import { smoke } from '../fixtures/api.js'
import { getPortalRequest } from '../../packages/domain/src/service-read.js'
test('S1-01 S1-03: verified requester, service queue, issue, events, SLA and public status', async (t) => {
  const f = await serviceFixture(t)
  const created = await f.create()
  assert.match(created.key, /^HELP-\d+$/)
  assert.equal(created.closed, false)
  assert.equal(created.can_rate, false)
  const issueId = await f.run(smoke.anna, async (tx) => {
    const db = await tx
      .selectFrom('service_requests')
      .selectAll()
      .where('id', '=', created.id)
      .executeTakeFirstOrThrow()
    assert.equal(db.requester_id, f.customer_id)
    assert.equal(db.channel, 'PORTAL')
    const events = await tx
      .selectFrom('request_events')
      .selectAll()
      .where('request_id', '=', created.id)
      .execute()
    assert.deepEqual(
      events.map((e) => e.kind),
      ['request.created'],
    )
    const opened = await tx
      .selectFrom('outbox_events')
      .select('event_type')
      .where('aggregate_id', '=', created.id)
      .execute()
    assert.ok(opened.some((e) => e.event_type === 'request.created'))
    return db.issue_id
  })
  await f.done(issueId)
  const closed = await f.run(f.customer_id, (tx, ctx) => getPortalRequest(tx, ctx, f.portal.slug, created.id))
  assert.equal(closed.closed, true)
  assert.equal(closed.can_rate, true)
  assert.ok(closed.version > created.version)
})
