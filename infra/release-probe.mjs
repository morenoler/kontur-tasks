// Executed on stdin inside the isolated API container by pnpm test:release.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { createDb, withTenant } from './dist/packages/db/src/index.js'
import { createFirstOwner } from './dist/packages/domain/src/bootstrap.js'

const env = process.env
assert.equal(env.NODE_ENV, 'test')
assert.equal(new URL(env.DATABASE_URL).pathname, '/kontur_release_test')
assert.equal(new URL(env.DATABASE_URL).hostname, 'db')
assert(!env.DATABASE_ADMIN_URL && !env.POSTGRES_PASSWORD)
assert(process.getuid() !== 0)
for (const path of ['.env', '.npmrc', '.git', 'dist/scripts/admin.js', 'dist/apps/worker', 'apps', 'tests']) {
  assert(!existsSync(path))
}

const get = (path, init) =>
  fetch('http://127.0.0.1:3100' + path, { redirect: 'error', signal: AbortSignal.timeout(8000), ...init })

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
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  assert(cookie)
  const me = await get('/api/v1/me', { headers: { cookie } })
  assert.equal(me.status, 200)
  assert.equal((await me.json()).user.id, owner.user_id)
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
