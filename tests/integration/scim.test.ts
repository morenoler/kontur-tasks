import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { withTenant } from '../../packages/db/src/index.js'
import { scimContent, uri, type ScimGroup, type ScimUser } from '../../packages/contracts/src/scim.js'
import { identityFixture, org } from '../fixtures/federation.js'
import { smoke } from '../fixtures/api.js'

type Method = 'POST' | 'PUT' | 'PATCH' | 'GET' | 'DELETE'
async function directory(t: TestContext) {
  const kit = await identityFixture(t)
  const admin = await kit.login()
  const grant = await kit.grant(admin)
  function api(token = grant.token, tenant = org) {
    return (path: string, method: Method = 'GET', body?: unknown, headers?: Record<string, string>) =>
      kit.server.inject({
        method,
        url: tenant + '/scim/v2/' + path,
        headers: {
          authorization: 'Bearer ' + token,
          ...(body === undefined ? {} : { 'content-type': scimContent }),
          ...headers,
        },
        ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
      })
  }
  return { ...kit, admin, credential: grant, api, send: api() }
}
const person = (userName: string, externalId?: string) => ({
  schemas: [uri.user],
  userName,
  externalId,
  displayName: 'Тест каталога',
})
const patch = (...Operations: unknown[]) => ({ schemas: [uri.patch], Operations })
const replace = (path: string, value: unknown) => patch({ op: 'Replace', path, value })
const query = (text: string) => '?filter=' + encodeURIComponent(text)
const work = 'new.person@north.test'

test('X3-02 B1-02: provisioning, first verified OIDC sign-in, conditional replace and removal revoke all sign-ins without taking another account', async (t) => {
  const f = await directory(t)
  const { send } = f
  const created = await send('Users', 'POST', person(work, 'north-01'))
  assert.equal(created.statusCode, 201, created.body)
  const resource = created.json<ScimUser>()
  const url = 'Users/' + resource.id
  assert.equal(created.headers.location, resource.meta.location)
  assert.equal(created.headers.etag, resource.meta.version)
  assert.match(String(created.headers['content-type']), /^application\/scim\+json/)
  assert.equal(resource.emails[0]!.value, work)
  assert.equal((await send('Users', 'POST', person(work))).statusCode, 409)
  assert.equal((await send('Users', 'POST', person('anna@north.test'))).statusCode, 409)
  assert.equal((await send('Users', 'POST', person('outside@south.test'))).statusCode, 403)
  assert.equal((await send('Users', 'POST', person('copy@north.test', 'north-01'))).statusCode, 409)
  assert.equal(
    (await f.db.selectFrom('users').select('id').where('email', '=', 'copy@north.test').execute()).length,
    0,
  )
  const directoryUser = await f.db
    .selectFrom('users')
    .select(['id', 'email_verified_at', 'directory_owner'])
    .where('email', '=', work)
    .executeTakeFirstOrThrow()
  assert.equal(directoryUser.directory_owner, smoke.north)
  assert.equal(directoryUser.email_verified_at, null)
  await assert.rejects(
    withTenant(f.db, smoke.south, (tx) =>
      tx.insertInto('memberships').values({ tenant_id: smoke.south, user_id: directoryUser.id }).execute(),
    ),
    /DIRECTORY_USER_OUT_OF_SCOPE/,
  )
  const reset = await f
    .browser()
    .send('/api/v1/auth/reset-requests', { method: 'POST', body: { email: work } })
  assert.ok(reset.statusCode < 300)
  assert.equal(
    (await f.db.selectFrom('auth_tokens').select('id').where('user_id', '=', directoryUser.id).execute())
      .length,
    0,
  )
  const client = f.browser()
  const login = await f.start(client, work)
  assert.equal((await login.complete()).statusCode, 200)
  assert.equal((await client.send('/oidc')).json().managed, true)
  const updated = await send(
    url,
    'PATCH',
    patch({ op: 'replace', value: { active: false, displayName: 'В отпуске' } }),
    { 'if-match': resource.meta.version },
  )
  assert.equal(updated.statusCode, 200, updated.body)
  assert.equal(updated.json().active, false)
  assert.equal((await client.send('/api/v1/me')).statusCode, 401)
  const denied = await f.start(f.browser(), work)
  assert.equal((await denied.complete()).statusCode, 401)
  assert.equal((await send(url, 'PUT', person(work), { 'if-match': resource.meta.version })).statusCode, 412)
  const reboot = await send(
    url,
    'PUT',
    { userName: work, name: { givenName: 'Вера', familyName: 'Орлова' }, active: true },
    { 'if-match': updated.json().meta.version },
  )
  assert.equal(reboot.statusCode, 200, reboot.body)
  assert.equal(reboot.json().displayName, 'Вера Орлова')
  assert.equal(reboot.json().externalId, undefined)
  const relogin = await f.start(f.browser(), work)
  assert.equal((await relogin.complete()).statusCode, 200)
  const other = 'other@north.test'
  assert.equal((await send(url, 'PATCH', replace('userName', other))).statusCode, 200)
  assert.equal((await send(url)).json().userName, other)
  assert.equal((await send(url, 'DELETE')).statusCode, 204)
  assert.equal((await send(url)).statusCode, 404)
  assert.equal((await send('Users')).json().totalResults, 0)
  assert.equal((await send('Users', 'POST', person(other))).statusCode, 201)
  const log = (await f.admin.send('/audit')).json().data
  assert.ok(log.some((row: { action: string }) => row.action === 'scim.users.deleted'))
  assert.ok(!JSON.stringify(log).includes(f.credential.token))
})

test('X3-02: SCIM groups map only directory IDs, batch patches are atomic, removal affects local access and membership ETags', async (t) => {
  const f = await directory(t)
  const { send } = f
  const member = async (email: string) => ({
    value: (await send('Users', 'POST', person(email))).json<ScimUser>().id,
  })
  const a = await member(work),
    b = await member('second@north.test')
  const input = { schemas: [uri.group], displayName: 'Орбита', members: [a], externalId: 'team-1' }
  const created = await send('Groups', 'POST', input)
  assert.equal(created.statusCode, 201, created.body)
  const row = created.json<ScimGroup>()
  const path = 'Groups/' + row.id
  assert.deepEqual(row.members, [a])
  assert.equal(
    (await send('Groups', 'POST', { ...input, displayName: 'Другая', members: [{ value: smoke.owner }] }))
      .statusCode,
    400,
  )
  const add = { op: 'add', path: 'members', value: [b, b] }
  const amended = await send(path, 'PATCH', patch(add))
  assert.equal(amended.statusCode, 200, amended.body)
  assert.equal(amended.json().members.length, 2)
  const stale = await send(path, 'DELETE', undefined, { 'if-match': row.meta.version })
  assert.equal(stale.statusCode, 412)
  const remove = { op: 'remove', path: 'members[value eq "' + a.value + '"]' }
  const failed = await send(
    path,
    'PATCH',
    patch(remove, { op: 'replace', path: 'members', value: [{ value: randomUUID() }] }),
  )
  assert.equal(failed.statusCode, 400)
  assert.equal((await send(path)).json().members.length, 2)
  const changed = await send(
    path,
    'PATCH',
    patch(remove, { op: 'replace', path: 'displayName', value: 'Ракета' }),
  )
  assert.deepEqual(changed.json().members, [b])
  assert.equal((await send(path, 'PATCH', patch(remove))).json().scimType, 'noTarget')
  const local = await f.admin.send('/groups')
  assert.equal(local.json().data.find((x: { name: string }) => x.name === 'Ракета').user_ids.length, 1)
  const renamed = await send(path, 'PUT', { displayName: 'Восток', members: [a, b] })
  assert.equal(renamed.statusCode, 200)
  assert.equal((await send('Users/' + b.value, 'DELETE')).statusCode, 204)
  const current = await send(path)
  assert.deepEqual(current.json().members, [a])
  assert.notEqual(current.headers.etag, renamed.headers.etag)
  assert.equal((await send(path, 'PATCH', patch({ op: 'remove', path: 'members' }))).json().members.length, 0)
  assert.equal((await send('Groups' + query('displayName eq "восток"'))).json().totalResults, 1)
  assert.equal((await send(path, 'DELETE')).statusCode, 204)
  assert.equal((await send(path)).statusCode, 404)
  assert.equal((await send('Groups')).json().totalResults, 0)
  assert.equal((await f.admin.send('/directory')).json().groups, 0)
})

test('X3-02: SCIM filters, paging, discovery, bearer-only credentials and live grant checks', async (t) => {
  const f = await directory(t)
  const { send } = f
  const config = await send('ServiceProviderConfig')
  assert.equal(config.json().patch.supported, true)
  assert.equal(config.json().filter.maxResults, 100)
  const created = await send('Users', 'POST', person(work, 'a'))
  const second = await send('Users', 'POST', {
    userName: 'hidden@north.test',
    active: false,
    externalId: 'b',
  })
  const id = created.json().id
  assert.equal(second.statusCode, 201)
  for (const filter of [
    'userName eq "NEW.PERSON@NORTH.TEST"',
    'id eq "' + id + '"',
    'active eq true',
    'externalId eq "a"',
    'displayName eq "Тест каталога"',
  ]) {
    const page = await send('Users' + query(filter))
    assert.equal(page.statusCode, 200, page.body)
    assert.equal(page.json().Resources[0].id, id)
  }
  for (const filter of ['name co "x"', 'active eq "yes"', 'id eq true']) {
    const bad = await send('Users' + query(filter))
    assert.equal(bad.statusCode, 400)
    assert.equal(bad.json().scimType, 'invalidFilter')
  }
  assert.equal((await send('Groups' + query('userName eq "unavailable"'))).statusCode, 400)
  const page = await send('Users?count=1&startIndex=2')
  assert.equal(page.json().totalResults, 2)
  assert.equal(page.json().startIndex, 2)
  assert.equal(page.json().itemsPerPage, 1)
  assert.equal((await send('Users?count=0')).json().itemsPerPage, 0)
  const limited = await f.grant(f.admin, ['users.read'])
  const read = f.api(limited.token)
  assert.equal((await read('Users')).statusCode, 200)
  assert.equal((await read('Groups')).statusCode, 403)
  assert.equal((await read('Users', 'POST', person(work))).statusCode, 403)
  assert.equal((await read('Users', 'GET', undefined, { cookie: f.admin.cookie })).statusCode, 403)
  assert.equal((await read('Users', 'GET', undefined, { origin: f.config.WEB_ORIGIN })).statusCode, 403)
  for (const query of [f.api('invalid'), f.api(limited.token, org.replace(smoke.north, smoke.south))]) {
    const failed = await query('Users')
    assert.equal(failed.statusCode, 401)
    assert.deepEqual(failed.json().schemas, [uri.error])
    assert.match(String(failed.headers['www-authenticate']), /^Bearer/)
  }
  assert.equal(
    (await f.admin.send('/directory/tokens/' + limited.id, { method: 'DELETE', version: limited.version }))
      .statusCode,
    204,
  )
  assert.equal((await read('Users')).statusCode, 401)
  const another = await f.grant(f.admin)
  await withTenant(f.db, smoke.north, (tx) =>
    tx
      .updateTable('directory_tokens')
      .set({ expires_at: sql<Date>`now()-interval '1 second'` })
      .where('id', '=', another.id)
      .execute(),
  )
  assert.equal((await f.api(another.token)('Users')).statusCode, 401)
})

test('X3-02: замена и удаление группы в каталоге не снимают выданный отдельно локальный доступ', async (t) => {
  const { send, admin } = await directory(t)
  const data = { displayName: 'Внешняя группа', members: [] }
  const created = await send('Groups', 'POST', data)
  assert.equal(created.statusCode, 201)
  const path = 'Groups/' + created.json<ScimGroup>().id
  type LocalGroup = { id: string; version: number; name: string; user_ids: string[] }
  const groups = await admin.send('/groups')
  const local = groups.json<{ data: LocalGroup[] }>().data.find((g) => g.name === data.displayName)!
  const groupPath = '/groups/' + local.id
  const attached = await admin.send(groupPath, {
    method: 'PATCH',
    version: local.version,
    body: { user_ids: [smoke.owner] },
  })
  assert.equal(attached.statusCode, 200)
  assert.equal((await send(path)).json().members.length, 0)
  assert.equal((await send(path, 'PUT', data)).statusCode, 409)
  assert.equal((await send(path, 'DELETE')).statusCode, 409)
  assert.deepEqual((await admin.send(groupPath)).json(), attached.json())
  assert.equal((await send(path)).statusCode, 200)
})
