import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { apiFixture, smoke } from '../fixtures/api.js'
import { withTenant } from '../../packages/db/src/index.js'
import { digest } from '../../packages/domain/src/session.js'
import type { Member, Invitation, Me } from '../../packages/contracts/src/types.js'
import type { Page } from '../../packages/contracts/src/client.js'

const auth = '/api/v1/auth/'
const me = '/api/v1/me'
const post = (body?: unknown) => ({ method: 'POST' as const, body })

test('B1-01 B1-02 A3-05 AC-A2-02: session cookie, CSRF, trusted origins, separate memberships and safe errors', async (t) => {
  const ctx = await apiFixture(t)
  const user = ctx.browser()
  assert.equal((await user.send(me)).statusCode, 401)
  assert.equal((await user.send(auth + 'demo', post())).statusCode, 404)
  const body = { email: 'Anna@north.test', password: ctx.password }
  for (const origin of [undefined, 'https://other.invalid', 'null']) {
    const denied = await user.send(auth + 'login', { ...post(body), headers: { origin } })
    assert.equal(denied.statusCode, 403)
    assert.equal(denied.headers['set-cookie'], undefined)
  }
  const login = await user.send(auth + 'login', post(body))
  assert.equal(login.statusCode, 200)
  const cookie = String(login.headers['set-cookie'])
  assert.match(cookie, /HttpOnly/)
  assert.match(cookie, /SameSite=Lax/)
  assert.doesNotMatch(cookie, /Domain=/)
  const token = user.cookie.split('=')[1]!
  const session = await ctx.db.selectFrom('sessions').selectAll().executeTakeFirstOrThrow()
  assert.equal(session.digest, digest(token))
  assert.equal(session.csrf_digest, digest(user.csrf))
  assert.ok(Math.abs(session.expires_at.getTime() - session.created_at.getTime() - 7 * 86400_000) < 5000)
  assert.deepEqual(
    user.me?.tenants.map((row) => row.slug),
    ['north'],
  )
  const north = await user.send('/members')
  assert.equal(north.statusCode, 200)
  assert.equal(north.json<Page<Member>>().data.length, 5)
  user.tenant = smoke.south
  const forbidden = await user.send('/members')
  assert.equal(forbidden.statusCode, 404)
  assert.equal(forbidden.json().code, 'NOT_FOUND')
  assert.equal(forbidden.json().trace_id, forbidden.headers['x-request-id'])
  assert.doesNotMatch(forbidden.body, /pavel|@|SELECT|stack|password|South/)
  for (const csrf of [undefined, 'different']) {
    assert.equal(
      (await user.send(auth + 'logout', { ...post(), headers: { 'x-csrf-token': csrf } })).statusCode,
      403,
    )
  }
  const clone = ctx.browser()
  clone.cookie = user.cookie
  assert.equal((await user.send(auth + 'logout', post())).statusCode, 204)
  assert.equal((await clone.send(me)).statusCode, 401)
  assert.ok(
    !ctx.logs.some((line) => [token, user.csrf, ctx.password, 'Anna@'].some((s) => s && line.includes(s))),
  )
  const owner = await ctx.login('owner@north.test')
  assert.equal(owner.me?.tenants.length, 2)
  owner.tenant = smoke.south
  assert.equal((await owner.send('/members')).json<Page<Member>>().data.length, 2)
})

test('B1-02 A3-05: login blocking uses both client address and identity, expires after 15 min and returns Retry-After', async (t) => {
  const ctx = await apiFixture(t)
  const guest = ctx.browser()
  const email = 'ivan@north.test'
  for (let i = 0; i < 10; i++) {
    const response = await guest.send(auth + 'login', post({ email, password: 'incorrect' }))
    assert.equal(response.statusCode, 401)
  }
  const good = post({ email, password: ctx.password })
  const blocked = await guest.send(auth + 'login', good)
  assert.equal(blocked.statusCode, 429)
  assert.equal(blocked.json().code, 'RATE_LIMITED')
  assert.ok(Number(blocked.headers['retry-after']) > 0)
  await ctx.login('elena@north.test')
  assert.equal((await guest.send(auth + 'login', { ...good, ip: '127.0.0.2' })).statusCode, 200)
  await ctx.db
    .updateTable('login_attempts')
    .set({ attempted_at: sql<Date>`now()-interval '16 minutes'` })
    .execute()
  await ctx.login(email)
})

test('B1-02: one-use 30 minute reset with generic response, key digest and revocation of all sessions', async (t) => {
  const f = await apiFixture(t)
  const first = await f.login()
  const second = await f.login()
  const anon = f.browser()
  const email = 'anna@north.test'
  for (const address of ['no-such@example.test', email, email]) {
    const requested = await anon.send(auth + 'reset-requests', post({ email: address }))
    assert.equal(requested.statusCode, 202)
    assert.deepEqual(requested.json(), { accepted: true })
  }
  const token = await f.mailFor(email)
  assert.equal(f.mail.length, 1)
  const tokens = await f.db.selectFrom('auth_tokens').selectAll().execute()
  assert.equal(tokens.length, 1)
  assert.equal(tokens[0]!.digest, digest(token))
  assert.ok(Math.abs(tokens[0]!.expires_at.getTime() - Date.now() - 1800000) < 6000)
  assert.equal((await anon.send(auth + 'reset', post({ token, password: 'short' }))).statusCode, 422)
  const password = randomUUID()
  const results = await Promise.all([
    anon.send(auth + 'reset', post({ token, password })),
    f.browser().send(auth + 'reset', post({ token, password })),
  ])
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [204, 410])
  for (const source of [first, second]) assert.equal((await source.send(me)).statusCode, 401)
  assert.equal((await anon.send(auth + 'login', post({ email, password: f.password }))).statusCode, 401)
  await anon.login(email, password)
  await anon.send(auth + 'reset-requests', post({ email }))
  const expired = await f.mailFor(email)
  await f.db
    .updateTable('auth_tokens')
    .set({ expires_at: new Date(0) })
    .execute()
  assert.equal(
    (await anon.send(auth + 'reset', post({ token: expired, password: f.password }))).statusCode,
    410,
  )
})

test('B1-02: idle and absolute expirations, and explicit local-only demo sign-in', async (t) => {
  const f = await apiFixture(t, { demo: true })
  const demo = f.browser()
  assert.equal((await demo.send(auth + 'demo', post())).statusCode, 200)
  assert.equal(demo.me?.user.id, smoke.anna)
  await f.db
    .updateTable('sessions')
    .set({ last_seen_at: sql<Date>`now()-interval '12 hours'` })
    .execute()
  assert.equal((await demo.send(me)).statusCode, 401)
  const active = await f.login()
  await f.db
    .updateTable('sessions')
    .set({ expires_at: new Date(0) })
    .execute()
  assert.equal((await active.send(me)).statusCode, 401)
})

test('B1-01 A3-03 A3-04: invitation expires in 72 hours, repeat revokes first, only one registration succeeds', async (t) => {
  const f = await apiFixture(t)
  const admin = await f.login()
  const email = 'new@example.test'
  const request = post({ email, roles: ['member'] })
  const key = randomUUID()
  const first = await admin.send('/invitations', { ...request, key })
  assert.equal(first.statusCode, 201)
  const sent = first.json<Invitation>()
  assert.equal(first.headers.etag, '"1"')
  assert.ok(String(first.headers.location).endsWith('/invitations/' + sent.id))
  assert.ok(Math.abs(Date.parse(sent.expires_at) - Date.now() - 72 * 3600000) < 6000)
  assert.equal(first.json().digest, undefined)
  const replay = await admin.send('/invitations', { ...request, key })
  assert.deepEqual(replay.json(), sent)
  const old = await f.mailFor(email)
  const repeated = await admin.send('/invitations', request)
  assert.equal(repeated.statusCode, 201)
  const token = await f.mailFor(email)
  assert.notEqual(old, token)
  const accept = (token: string) =>
    f.browser().send(auth + 'accept-invitation', post({ token, name: 'Мария', password: f.password }))
  assert.equal((await accept(old)).statusCode, 410)
  const both = await Promise.all([accept(token), accept(token)])
  assert.deepEqual(both.map((e) => e.statusCode).sort(), [200, 410])
  const visitor = await f.login(email)
  assert.deepEqual(
    visitor.me?.tenants.map((e) => e.role),
    ['member'],
  )
  assert.equal((await visitor.send('/invitations', request)).statusCode, 403)
  assert.equal((await admin.send('/invitations', request)).statusCode, 409)
  await withTenant(f.db, smoke.north, async (tx) => {
    const records = await tx.selectFrom('invitations').selectAll().where('email', '=', email).execute()
    assert.equal(records.length, 2)
    assert.equal(records.filter((row) => row.accepted_at).length, 1)
    assert.equal(records.filter((row) => row.revoked_at).length, 1)
    const audit = await tx.selectFrom('audit_log').select('changes').execute()
    assert.ok(!JSON.stringify(audit).includes(token))
  })
})

test('B1-01 B1-02: invitation for an existing user requires matching identity, leaving preserves authorship and global account', async (t) => {
  const f = await apiFixture(t)
  const admin = await f.login()
  const email = 'pavel@south.test'
  assert.equal((await admin.send('/invitations', post({ email, roles: ['owner'] }))).statusCode, 403)
  assert.equal((await admin.send('/invitations', post({ email, roles: ['member'] }))).statusCode, 201)
  const token = await f.mailFor(email)
  assert.equal((await admin.send(auth + 'accept-invitation', post({ token }))).statusCode, 403)
  assert.equal(
    (await f.browser().send(auth + 'accept-invitation', post({ token, name: 'Test', password: f.password })))
      .statusCode,
    409,
  )
  const user = await f.login(email)
  const accept = await user.send(auth + 'accept-invitation', post({ token }))
  assert.equal(accept.statusCode, 200)
  const profile = accept.json<Me>()
  assert.equal(profile.tenants.length, 2)
  const membership = profile.tenants.find((t) => t.id === smoke.north)!
  assert.equal(
    (
      await user.send('/members/' + membership.membership_id, {
        method: 'DELETE',
        version: membership.membership_version,
      })
    ).statusCode,
    204,
  )
  assert.equal((await user.send('/members')).statusCode, 404)
  assert.deepEqual(
    (await user.send(me)).json<Me>().tenants.map((t) => t.slug),
    ['south'],
  )
  await withTenant(f.db, smoke.north, async (tx) => {
    assert.equal(
      (
        await tx
          .selectFrom('audit_log')
          .select('actor_id')
          .where('action', '=', 'membership.left')
          .executeTakeFirst()
      )?.actor_id,
      smoke.pavel,
    )
  })
})
