// Executed on stdin inside the isolated API container by pnpm test:release.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { createDb, withTenant } from './dist/packages/db/src/index.js'
import { createFirstOwner } from './dist/packages/domain/src/bootstrap.js'

const env = process.env
assert.equal(env.NODE_ENV, 'production')
assert.equal(env.WEB_ORIGIN, 'https://app.release.test:8443')
assert.equal(env.S3_ENDPOINT, 'https://objects.release.test:9443')
assert.equal(env.MAIL_MODE, 'smtp')
assert.equal(env.VERIFY_TLS_KEY, undefined)
assert.notEqual(env.NODE_TLS_REJECT_UNAUTHORIZED, '0')
assert.equal(new URL(env.DATABASE_URL).pathname, '/kontur_release_test')
assert.equal(new URL(env.DATABASE_URL).hostname, 'db')
assert(!env.DATABASE_ADMIN_URL && !env.POSTGRES_PASSWORD)
assert(process.getuid() !== 0)
for (const path of ['.env', '.npmrc', '.git', 'dist/scripts/admin.js', 'dist/apps/worker', 'apps', 'tests']) {
  assert(!existsSync(path))
}

const get = (path, init) =>
  fetch(env.WEB_ORIGIN + path, { redirect: 'error', signal: AbortSignal.timeout(8000), ...init })

for (const status of ['live', 'ready']) {
  const response = await get('/health/' + status)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).status, status)
}
const html = await (await get('/login')).text()
assert(html.includes('id="root"'))
const script = html.match(/src="(\/assets\/[\w.-]+\.js)"/)?.[1]
assert(script)
const bundle = await get(script)
assert.equal(bundle.status, 200)
assert(bundle.headers.get('content-type')?.includes('javascript'))
assert((await bundle.text()).length > 1000)
assert.equal((await get('/metrics')).status, 404)
const metrics = await get('/metrics', { headers: { authorization: 'Bearer ' + env.METRICS_TOKEN } })
assert.equal(metrics.status, 200)
assert((await metrics.text()).includes('# TYPE kontur_http_requests_total counter'))
assert.equal((await get('/api/v1/me')).status, 401)

const email = 'operator@release.test'
const password = randomBytes(32).toString('base64url')
const db = createDb(env.DATABASE_URL)
try {
  const owner = await createFirstOwner(db, {
    slug: 'release-test',
    tenantName: 'Release test',
    name: 'Operator',
    email,
    password,
  })
  const login = await get('/api/v1/auth/login', {
    method: 'POST',
    headers: { origin: env.WEB_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  assert.equal(login.status, 200)
  assert.equal((await login.json()).user.id, owner.user_id)
  const header = login.headers.get('set-cookie')
  assert(header && /;\s*Secure(?:;|$)/i.test(header))
  assert(/;\s*HttpOnly(?:;|$)/i.test(header))
  assert(/;\s*SameSite=Lax(?:;|$)/i.test(header))
  const cookie = header.split(';')[0]
  assert(cookie)
  const crossOrigin = await get('/api/v1/auth/login', {
    method: 'POST',
    headers: { origin: 'https://other.release.test', 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  assert.equal(crossOrigin.status, 403)
  assert(!crossOrigin.headers.has('set-cookie'))
  const me = await get('/api/v1/me', { headers: { cookie } })
  assert.equal(me.status, 200)
  const profile = await me.json()
  assert.equal(profile.user.id, owner.user_id)
  assert(profile.csrf_token)
  assert(me.headers.has('strict-transport-security'))
  const root = '/api/v1/tenants/' + owner.tenant_id
  // This production smoke run intentionally has no connection vault. Other
  // modules stay ready and the administrator sees the missing prerequisite.
  const integrations = await get(root + '/connections', { headers: { cookie } })
  assert.equal(integrations.status, 200)
  assert.deepEqual((await integrations.json()).capabilities, {
    secret_storage: false,
    webhook_destinations: false,
    webhook_connection_ids: [],
  })
  const write = (path, body, version, key = randomUUID()) =>
    get(root + path, {
      method: version ? 'PATCH' : 'POST',
      headers: {
        origin: env.WEB_ORIGIN,
        cookie,
        'x-csrf-token': profile.csrf_token,
        'idempotency-key': key,
        'content-type': 'application/json',
        ...(version ? { 'if-match': '"' + version + '"' } : {}),
      },
      body: JSON.stringify(body),
    })
  const created = await write('/projects', {
    name: 'Release checks',
    key: 'CHECK',
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  assert.equal(created.status, 201)
  const project = await created.json()
  const key = randomUUID()
  const create = () =>
    write(
      '/projects/' + project.id + '/issues',
      {
        type_id: project.types[0].id,
        summary: 'Check release',
      },
      undefined,
      key,
    )
  const initial = await create()
  assert.equal(initial.status, 201)
  assert.equal(initial.headers.get('etag'), '"1"')
  const issue = await initial.json()
  const repeated = await create()
  assert.equal(repeated.status, 201)
  assert.equal((await repeated.json()).id, issue.id)
  const path = '/issues/' + issue.id
  const update = await write(path, { description: 'Confirmed' }, issue.version)
  assert.equal(update.status, 200)
  assert.equal(update.headers.get('etag'), '"2"')
  const stale = await write(path, { description: 'Out of date' }, issue.version)
  assert.equal(stale.status, 412)
  assert.equal((await stale.json()).code, 'STALE_VERSION')
  const after = await get(root + path, { headers: { cookie } })
  assert.equal(after.status, 200)
  assert.equal((await after.json()).description, 'Confirmed')
  // The owner command writes to the outbox. Only the live worker can project
  // this event into the tenant's journal.
  let delivered = false
  for (let i = 0; i < 40 && !delivered; i++) {
    const events = await withTenant(db, owner.tenant_id, (tx) =>
      tx
        .selectFrom('event_journal')
        .select('event_id')
        .where('event_type', '=', 'membership.created')
        .execute(),
    )
    assert(events.length <= 1)
    delivered = events.length === 1
    if (!delivered) await wait(500)
  }
  assert(delivered, 'Missing membership event in the journal')
} finally {
  await db.destroy()
}
console.log('release probe passed')
