import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../../apps/api/src/server.js'
import { Telemetry } from '../../packages/adapters/src/observability.js'
import { temporaryDatabase } from '../fixtures/database.js'

test('X2-05 Q1-08 Q2-01: application deep links, native panel permissions and private fallback responses', async (t) => {
  const cluster = await temporaryDatabase(false)
  t.after(cluster.close)
  const root = await mkdtemp(join(tmpdir(), 'kontur-static-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const index = '<!doctype html><title>Kontur task workspace</title>'
  await writeFile(join(root, 'index.html'), index)
  for (const name of ['blockers.html', 'blockers.css', 'blockers.js', 'push-worker.js', 'mark.svg'])
    await copyFile(join('apps/web/public', name), join(root, name))
  const records: string[] = []
  const { app, server } = await createServer({
    config: cluster.config,
    staticRoot: root,
    telemetry: new Telemetry((line) => records.push(line)),
  })
  t.after(() => app.close())
  const read = (url: string) => server.inject({ method: 'GET', url })
  for (const path of [
    '/login',
    '/auth/oidc/callback?code=not-in-logs',
    '/reset',
    '/invite',
    '/t/north/dashboards?project_id=example',
    '/t/north/i/SHOP-42',
  ]) {
    const page = await read(path)
    assert.equal(page.statusCode, 200)
    assert.equal(page.body, index)
    assert.match(String(page.headers['content-security-policy']), /frame-ancestors 'none'/)
    assert.equal(page.headers['referrer-policy'], 'no-referrer')
    assert.equal(page.headers['cache-control'], 'private, no-store')
  }
  const frame = await read('/blockers.html')
  assert.equal(frame.statusCode, 200)
  assert.match(frame.body, /blockers.js/)
  assert.equal(frame.headers['x-frame-options'], 'SAMEORIGIN')
  const policy = String(frame.headers['content-security-policy'])
  for (const rule of [
    "default-src 'none'",
    "frame-ancestors 'self'",
    "form-action 'none'",
    "script-src 'self'",
    "style-src 'self'",
  ])
    assert.ok(policy.includes(rule))
  for (const name of ['blockers.js', 'blockers.css', 'mark.svg', 'push-worker.js']) {
    const response = await read('/' + name)
    assert.equal(response.statusCode, 200)
    assert.equal(
      response.headers['cross-origin-resource-policy'],
      name.startsWith('blockers.') ? 'cross-origin' : 'same-origin',
    )
    assert.equal(response.headers['set-cookie'], undefined)
  }
  for (const path of ['/api/v1/missing', '/unknown', '/forms/not-a-form', '/not-found.js']) {
    const response = await read(path)
    assert.equal(response.statusCode, 404)
    assert.equal(response.json().code, 'NOT_FOUND')
  }
  assert.doesNotMatch(records.join(''), /SHOP-42|not-in-logs/)
})
