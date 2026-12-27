import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke, Browser } from '../fixtures/api.js'
import { createServer } from '../../apps/api/src/server.js'
import { Telemetry } from '../../packages/adapters/src/observability.js'
import type { Member, Me, AuditEntry } from '../../packages/contracts/src/types.js'
import type { Page } from '../../packages/contracts/src/client.js'

const me = '/api/v1/me'
test('A3-02 A3-03 A3-04 A3-05 B1-02: concurrent profile changes, replay scope, strong preconditions, safe localized errors', async (t) => {
  const f = await apiFixture(t)
  const user = await f.login()
  const key = randomUUID()
  const patch = {
    method: 'PATCH' as const,
    key,
    body: { name: 'Новое имя', locale: 'en', timezone: 'Europe/Moscow', preferences: { mentions: true } },
  }
  const missing = await user.send(me, patch)
  assert.equal(missing.statusCode, 428)
  assert.equal((await user.send(me, { ...patch, version: 1, noKey: true })).statusCode, 428)
  const extra = await user.send(me, {
    ...patch,
    version: 1,
    body: { ...patch.body, email: 'private@example.test' },
    headers: { 'accept-language': 'en-US' },
  })
  assert.equal(extra.statusCode, 422)
  assert.equal(extra.json().message, 'Check the field values')
  assert.equal(extra.json().errors[0].field, 'email')
  assert.doesNotMatch(extra.body, /private@example/)
  assert.equal(
    (await user.send(me, { ...patch, body: { timezone: 'Mars/Local' }, version: 1 })).statusCode,
    422,
  )
  const duplicate = await Promise.all([
    user.send(me, { ...patch, version: 1 }),
    user.send(me, { ...patch, version: 1 }),
  ])
  for (const res of duplicate) {
    assert.equal(res.statusCode, 200)
    assert.equal(res.headers.etag, '"2"')
    assert.deepEqual(res.json<Me>().user.preferences, { mentions: true })
  }
  const reused = await user.send(me, { ...patch, version: 2 })
  assert.equal(reused.json().code, 'KEY_REUSED')
  const stale = await user.send(me, { ...patch, key: randomUUID(), version: 1 })
  assert.equal(stale.statusCode, 412)
  assert.equal(stale.json().code, 'STALE_VERSION')
  const final = await user.send(me, { method: 'PATCH', version: 2, body: { preferences: { email: false } } })
  assert.equal(final.json<Me>().user.name, patch.body.name)
  assert.deepEqual(final.json<Me>().user.preferences, { mentions: true, email: false })
  const oversized = await user.send(me, { method: 'PATCH', version: 3, body: { name: 'x'.repeat(1048576) } })
  assert.equal(oversized.statusCode, 413)
  assert.equal(oversized.json().code, 'PAYLOAD_TOO_LARGE')
  const broken = await f.server.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin: f.config.WEB_ORIGIN, 'content-type': 'application/json' },
    payload: '{"bad":',
  })
  assert.equal(broken.statusCode, 400)
  assert.equal(broken.json().code, 'BAD_REQUEST')
})

test('A3-02 A3-04 B1-01 B1-02: authorization is reevaluated before cached data, last owner and lost membership', async (t) => {
  const f = await apiFixture(t)
  const owner = await f.login('owner@north.test')
  const admin = await f.login()
  const reader = await f.login('ivan@north.test')
  const roster = (await owner.send('/members')).json<Page<Member>>().data
  const get = (id: string) => roster.find((r) => r.user_id === id)!
  const id = get(smoke.owner).id
  for (const op of [{ method: 'DELETE' as const }, { method: 'PATCH' as const, body: { role: 'member' } }]) {
    const denied = await owner.send('/members/' + id, { ...op, version: 1 })
    assert.equal(denied.statusCode, 409)
    assert.equal(denied.json().code, 'LAST_OWNER')
  }
  const demote = { method: 'PATCH' as const, body: { role: 'member' }, version: 1 }
  assert.equal((await admin.send('/members/' + id, demote)).statusCode, 403)
  assert.equal((await reader.send('/audit')).statusCode, 403)
  assert.equal((await reader.send('/members/' + id, demote)).statusCode, 403)
  const invite = {
    method: 'POST' as const,
    body: { email: 'other@example.test', roles: ['member'] },
    key: randomUUID(),
  }
  assert.equal((await admin.send('/invitations', invite)).statusCode, 201)
  const target = '/members/' + get(smoke.anna).id
  const changed = await owner.send(target, demote)
  assert.equal(changed.statusCode, 200)
  assert.equal(changed.headers.etag, '"2"')
  assert.equal((await admin.send('/invitations', invite)).statusCode, 403)
  const disabled = { method: 'PATCH' as const, body: { state: 'DISABLED' }, version: 2, key: randomUUID() }
  assert.equal((await owner.send(target, disabled)).statusCode, 200)
  assert.equal((await owner.send(target, disabled)).json<Member>().version, 3)
  assert.equal((await admin.send('/invitations', invite)).statusCode, 404)
  assert.equal((await admin.send('/members')).statusCode, 404)
  const profile = await admin.send(me)
  assert.equal(profile.statusCode, 200)
  assert.equal(profile.json<Me>().tenants.length, 0)
  const audits = (await owner.send('/audit?action=membership.updated&target_id=' + get(smoke.anna).id)).json<
    Page<AuditEntry>
  >()
  assert.equal(audits.data.length, 2)
  assert.ok(audits.data.every((row) => row.actor_id === smoke.owner))
  assert.doesNotMatch(JSON.stringify(audits), /password|digest|token/i)
})

test('A3-02 AC-A2-02: stable pagination hides unrelated data and invalidates on user, query or access change', async (t) => {
  const f = await apiFixture(t)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const seen = new Set<string>()
  const first = (await anna.send('/members?limit=2')).json<Page<Member>>()
  assert.equal(first.has_more, true)
  const next = '/members?limit=2&cursor=' + first.next_cursor
  let page = first
  do {
    for (const row of page.data) {
      assert.ok(!seen.has(row.id))
      seen.add(row.id)
    }
    if (!page.has_more) break
    page = (await anna.send('/members?limit=2&cursor=' + page.next_cursor)).json<Page<Member>>()
  } while (seen.size < 10)
  assert.equal(seen.size, 5)
  assert.equal(page.next_cursor, null)
  assert.equal((await anna.send(next + '&q=Иван')).json().code, 'CURSOR_INVALID')
  assert.equal((await ivan.send(next)).statusCode, 409)
  assert.deepEqual((await anna.send('/members?q=missing')).json(), {
    data: [],
    next_cursor: null,
    has_more: false,
  })
  assert.equal(
    (await anna.send('/members?q=' + encodeURIComponent('ивАН'))).json<Page<Member>>().data[0]?.user_id,
    smoke.ivan,
  )
  for (const limit of ['0', '101', 'NaN'])
    assert.equal((await anna.send('/members?limit=' + limit)).statusCode, 422)
  const victim = (await anna.send('/members?q=elena')).json<Page<Member>>().data[0]!
  assert.equal(
    (await anna.send('/members/' + victim.id, { method: 'PATCH', body: { state: 'DISABLED' }, version: 1 }))
      .statusCode,
    200,
  )
  assert.equal((await anna.send(next)).json().code, 'CURSOR_INVALID')
})

test('B1-02: secure cookies outside local profiles, opt-in demo cannot authenticate remotely', async (t) => {
  const f = await apiFixture(t)
  const config = { ...f.config, local: false, WEB_ORIGIN: 'https://kontur.example' }
  const { app, server } = await createServer({
    config,
    db: f.db,
    telemetry: new Telemetry(() => {}),
    staticRoot: false,
  })
  t.after(() => app.close())
  const agent = new Browser(server, config.WEB_ORIGIN)
  const result = await agent.send('/api/v1/auth/login', {
    method: 'POST',
    body: { email: 'anna@north.test', password: f.password },
  })
  assert.equal(result.statusCode, 200)
  assert.match(String(result.headers['set-cookie']), /; Secure/)
  assert.equal((await agent.send('/api/v1/auth/demo', { method: 'POST' })).statusCode, 404)
  assert.equal(
    (
      await agent.send('/api/v1/auth/logout', {
        method: 'POST',
        headers: { origin: 'http://localhost:3000' },
      })
    ).statusCode,
    403,
  )
})
