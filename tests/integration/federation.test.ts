import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { withTenant } from '../../packages/db/src/index.js'
import { smoke } from '../fixtures/api.js'
import { identityFixture, issuer } from '../fixtures/federation.js'

const auth = '/api/v1/auth/'
const post = (body: unknown) => ({ method: 'POST' as const, body })
const start = auth + 'oidc/start'
const local = 'owner@north.test'

test('X3-02 B1-02: no implicit account takeover, explicit link, scoped session, replay rejection and unlink revoke existing sessions', async (t) => {
  const f = await identityFixture(t)
  const localUser = await f.login(local)
  const anonymous = f.browser()
  assert.equal((await anonymous.send(auth + 'options')).json().oidc_enabled, true)
  assert.equal((await localUser.send('/oidc')).json().linked, false)
  const denied = await f.start(anonymous, local)
  assert.equal((await denied.complete()).statusCode, 401)
  const link = await f.start(localUser, local, 'link')
  assert.equal((await link.complete(localUser, '')).statusCode, 401)
  assert.equal((await link.complete(localUser, 'kontur_oidc=' + 't'.repeat(43))).statusCode, 401)
  assert.equal(f.count(), 1)
  assert.equal((await link.complete()).statusCode, 200)
  assert.equal((await link.complete()).statusCode, 401)
  assert.equal(f.count(), 2)
  const info = (await localUser.send('/oidc')).json()
  assert.deepEqual(info, { linked: true, enabled: true, managed: false, scoped: false, issuer })
  const changedSubject = await f.start(anonymous, local, 'login', 'another')
  assert.equal((await changedSubject.complete()).statusCode, 401)
  const attempt = await f.start(anonymous, local)
  const result = await attempt.complete()
  assert.equal(result.statusCode, 200)
  assert.equal(result.json().user.id, smoke.owner)
  assert.equal(result.json().tenants.length, 1)
  assert.equal((await anonymous.send('/api/v1/me')).json().tenants[0].id, smoke.north)
  assert.equal((await anonymous.send('/oidc')).json().scoped, true)
  assert.equal((await anonymous.send('/oidc', { method: 'DELETE' })).statusCode, 403)
  assert.equal((await anonymous.send(start, post({ slug: 'north', mode: 'link' }))).statusCode, 403)
  assert.equal(
    (await anonymous.send(auth + 'accept-invitation', post({ token: 'a'.repeat(40) }))).statusCode,
    403,
  )
  anonymous.tenant = smoke.south
  assert.equal((await anonymous.send('/members')).statusCode, 404)
  assert.equal((await anonymous.send('/forms/' + randomUUID())).statusCode, 404)
  assert.equal((await localUser.send('/oidc', { method: 'DELETE' })).statusCode, 204)
  assert.equal((await anonymous.send('/api/v1/me')).statusCode, 401)
  assert.equal((await localUser.send('/oidc', { method: 'DELETE' })).statusCode, 404)
  const events = (await localUser.send('/audit')).json().data
  assert.ok(events.some((e: { action: string }) => e.action === 'oidc.linked'))
  assert.ok(events.some((e: { action: string }) => e.action === 'oidc.signed_in'))
  const log = JSON.stringify(events) + f.logs.join('')
  for (const secret of [attempt.binding, attempt.code, attempt.state, f.key, 'staff:' + local])
    assert.ok(!log.includes(secret!))
})

test('X3-02: state is short lived, session bound and single use even under parallel exchange, provider and domain restrictions apply', async (t) => {
  const f = await identityFixture(t)
  const client = await f.login()
  const anon = f.browser()
  assert.equal((await anon.send(start, post({ mode: 'link', slug: 'north' }))).statusCode, 403)
  assert.equal((await client.send(start, post({ mode: 'login', slug: 'north' }))).statusCode, 403)
  for (const slug of ['missing', 'south'])
    assert.equal((await anon.send(start, post({ mode: 'login', slug }))).statusCode, 404)
  const account = 'anna@north.test'
  const another = await f.login()
  const stolen = await f.start(client, account, 'link')
  assert.equal((await stolen.complete(another)).statusCode, 401)
  const wrong = await f.start(client, 'ivan@north.test', 'link')
  assert.equal((await wrong.complete()).statusCode, 401)
  const outside = await f.start(client, 'pavel@south.test', 'link')
  assert.equal((await outside.complete()).statusCode, 403)
  const expired = await f.start(client, account, 'link')
  await withTenant(f.db, smoke.north, async (tx) => {
    const row = await tx.deleteFrom('oidc_attempts').returningAll().executeTakeFirstOrThrow()
    await tx
      .insertInto('oidc_attempts')
      .values({ ...row, expires_at: sql<Date>`now()-interval '10 minutes'` })
      .execute()
  })
  assert.equal((await expired.complete()).statusCode, 401)
  const unverified = await f.start(client, account, 'link')
  f.codes.get(unverified.code)!.email_verified = false
  assert.equal((await unverified.complete()).statusCode, 401)
  const attempt = await f.start(client, account, 'link')
  const n = f.count()
  const results = await Promise.all([attempt.complete(), attempt.complete()])
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 401])
  assert.equal(f.count(), n + 1)
  f.config.IDENTITY_REALMS = JSON.stringify([{ tenant_id: smoke.north, domains: ['north.test'] }])
  assert.equal((await anon.send(start, post({ mode: 'login', slug: 'north' }))).statusCode, 404)
  assert.equal((await client.send('/oidc')).json().enabled, false)
})

test('X3-02 X3-01: SCIM grants require active administrators and never return the secret twice or expose it in history', async (t) => {
  const f = await identityFixture(t)
  const admin = await f.login()
  const member = await f.login('ivan@north.test')
  const path = '/directory/tokens'
  const key = randomUUID()
  const request = { ...post({ name: 'Staff', expires_in_days: 7, scopes: ['users.read'] }), key }
  assert.equal((await member.send('/directory')).statusCode, 403)
  assert.equal((await member.send(path, request)).statusCode, 403)
  const result = await admin.send(path, request)
  assert.equal(result.statusCode, 201)
  const { id, token } = result.json()
  assert.ok(token.startsWith('kt_scim_'))
  const replay = await admin.send(path, request)
  assert.equal(replay.statusCode, 201)
  assert.equal(replay.json().id, id)
  assert.equal(replay.json().token, undefined)
  const info = await admin.send('/directory')
  assert.equal(info.json().tokens.length, 1)
  assert.ok(info.json().base_url.endsWith('/scim/v2'))
  for (const response of [info, replay, await admin.send('/audit')]) assert.ok(!response.body.includes(token))
  assert.ok(!f.logs.join('').includes(token))
  const remove = path + '/' + id
  assert.equal((await admin.send(remove, { method: 'DELETE', version: 2 })).statusCode, 412)
  assert.equal((await admin.send(remove, { method: 'DELETE', version: 1 })).statusCode, 204)
  assert.equal((await admin.send(remove, { method: 'DELETE', version: 2 })).statusCode, 204)
  assert.ok((await admin.send('/directory')).json().tokens[0].revoked_at)
  assert.equal(
    (await admin.send(path + '/' + randomUUID(), { method: 'DELETE', version: 1 })).statusCode,
    404,
  )
  f.config.IDENTITY_REALMS = undefined
  assert.equal((await admin.send('/directory')).json().configured, false)
  assert.equal((await admin.send(path, { ...request, key: randomUUID() })).statusCode, 404)
})

test('X3-02 AC-X3-01: disabling identity closes directory sessions and permanently revokes active keys without removing links', async (t) => {
  const f = await identityFixture(t)
  const owner = await f.login(local)
  const directory = await f.grant(owner)
  const linked = await f.start(owner, local, 'link')
  assert.equal((await linked.complete()).statusCode, 200)
  const other = f.browser()
  const login = await f.start(other, local)
  assert.equal((await login.complete()).statusCode, 200)
  const pending = await f.start(f.browser(), local)
  const toggle = async (profile: string, version: number) =>
    owner.send('/organization/features', { method: 'PUT', body: { profile }, version })
  assert.equal((await toggle('TEAM', 1)).statusCode, 200)
  assert.equal((await other.send('/api/v1/me')).statusCode, 401)
  assert.equal((await owner.send('/oidc')).statusCode, 403)
  assert.equal((await owner.send('/directory')).statusCode, 403)
  assert.equal((await toggle('SCALE', 2)).statusCode, 200)
  assert.equal((await pending.complete()).statusCode, 401)
  assert.equal((await other.send('/api/v1/me')).statusCode, 401)
  assert.equal((await owner.send('/oidc')).json().linked, true)
  const after = (await owner.send('/directory')).json().tokens[0]
  assert.equal(after.id, directory.id)
  assert.ok(after.revoked_at)
})
