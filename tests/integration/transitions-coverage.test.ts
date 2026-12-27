import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page } from '../../packages/contracts/src/client.js'
import type { IssueDetail, Transition } from '../../packages/contracts/src/types.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedIssues } from '../../packages/db/src/seed-issues.js'
import { smokeProjects } from '../../packages/db/src/seed-projects.js'
import { apiFixture, smoke } from '../fixtures/api.js'

test('B3-01 B3-02: mismatched transition, forbidden resolution and inactive resolution never change issue history', async (t) => {
  const f = await apiFixture(t)
  await seedIssues(f.db, f.config)
  const author = await f.login()
  const viewer = await f.login('elena@north.test')
  const created = await author.send('/projects/' + smokeProjects.north + '/issues', {
    method: 'POST',
    body: { type_id: smokeProjects.bug, summary: 'Ограничения переходов' },
  })
  assert.equal(created.statusCode, 201)
  const issue = created.json<IssueDetail>()
  const route = '/issues/' + issue.id
  const actions = route + '/transitions'
  const choices = async () => (await author.send(actions)).json<Page<Transition>>().data
  const request = (transition_id: string, version: number, resolution_id?: string) => ({
    method: 'POST' as const,
    version,
    body: { transition_id, fields: resolution_id ? { resolution_id } : {} },
  })
  const start = (await choices()).find((option) => option.to_status.code === 'DOING')!
  assert.equal((await viewer.send(actions, request(start.id, 1))).statusCode, 403)
  const mismatch = await author.send(actions, request(smokeProjects.close, 1, smokeProjects.fixed))
  assert.equal(mismatch.statusCode, 409)
  assert.equal(mismatch.json().code, 'CONFLICT')
  const invalid = await author.send(actions, request(start.id, 1, smokeProjects.fixed))
  assert.equal(invalid.statusCode, 422)
  assert.equal(invalid.json().errors[0].code, 'NOT_ALLOWED')
  assert.equal((await author.send(route)).json<IssueDetail>().version, 1)
  assert.equal((await author.send(actions, request(start.id, 1))).statusCode, 200)
  const review = (await choices()).find((option) => option.to_status.code === 'REVIEW')!
  assert.equal((await author.send(actions, request(review.id, 2))).statusCode, 200)
  await withTenant(f.db, smoke.north, (tx) =>
    tx.updateTable('resolutions').set({ active: false }).where('id', '=', smokeProjects.fixed).execute(),
  )
  const close = (await choices()).find((option) => option.id === smokeProjects.close)!
  const options = close.fields.resolution_id!.options
  assert.ok(options.length > 0 && !options.some((option) => option.id === smokeProjects.fixed))
  for (const id of [smokeProjects.fixed, randomUUID()]) {
    const rejected = await author.send(actions, request(close.id, 3, id))
    assert.equal(rejected.statusCode, 422)
    assert.equal(rejected.json().errors[0].code, 'UNAVAILABLE')
  }
  const current = (await author.send(route)).json<IssueDetail>()
  assert.equal(current.version, 3)
  assert.equal(current.status.code, 'REVIEW')
  assert.equal(current.resolution, null)
  await withTenant(f.db, smoke.north, async (tx) => {
    const history = await tx
      .selectFrom('issue_changes')
      .select('kind')
      .where('issue_id', '=', issue.id)
      .orderBy('issue_version')
      .execute()
    assert.deepEqual(
      history.map((entry) => entry.kind),
      ['issue.created', 'issue.transitioned', 'issue.transitioned'],
    )
    const changes = await tx
      .selectFrom('outbox_events')
      .select('event_type')
      .where('aggregate_id', '=', issue.id)
      .orderBy('aggregate_version')
      .execute()
    assert.deepEqual(
      changes.map((item) => item.event_type),
      history.map((entry) => entry.kind),
    )
  })
  const done = await author.send(actions, request(close.id, 3, options[0]!.id))
  assert.equal(done.statusCode, 200)
  assert.equal(done.json<IssueDetail>().resolution_id, options[0]!.id)
})
