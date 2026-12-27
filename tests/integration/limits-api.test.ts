import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apiFixture } from '../fixtures/api.js'
test('Q1-02: limits are role-gated, shared between sessions, independent per account, enforced on rejected commands', async (t) => {
  const f = await apiFixture(t)
  const [anna, another, ivan] = await Promise.all([f.login(), f.login(), f.login('ivan@north.test')])
  const defaults = await anna.send('/limits')
  assert.equal(defaults.statusCode, 200)
  assert.deepEqual(defaults.json(), { read: 300, write: 60, search: 20, public_form: 10, version: 1 })
  assert.equal((await ivan.send('/limits')).statusCode, 403)
  assert.equal(
    (await anna.send('/limits', { method: 'PATCH', version: 1, body: { read: 1501 } })).statusCode,
    422,
  )
  const saved = await anna.send('/limits', {
    method: 'PATCH',
    version: 1,
    body: { read: 2, search: 1, write: 3 },
  })
  assert.equal(saved.statusCode, 200)
  assert.equal(saved.headers.etag, '"2"')
  assert.equal(
    (await anna.send('/limits', { method: 'PATCH', version: 1, body: { search: 3 } })).statusCode,
    412,
  )
  const rejected = await another.send('/limits', { method: 'PATCH', version: 2, body: { read: 300 } })
  assert.equal(rejected.statusCode, 429)
  assert.equal(rejected.json().code, 'RATE_LIMITED')
  assert.ok(Number(rejected.headers['retry-after']) > 0)
  assert.equal((await anna.send('/projects')).statusCode, 200)
  assert.equal((await another.send('/home')).statusCode, 429)
  assert.equal((await ivan.send('/home')).statusCode, 200)
  const query = {
    method: 'POST' as const,
    noKey: true,
    body: { jql: 'summary ~ "аналитика"', fields: ['key'] },
  }
  assert.equal((await another.send('/search', query)).statusCode, 200)
  assert.equal((await anna.send('/search', query)).statusCode, 429)
  assert.equal((await ivan.send('/search', query)).statusCode, 200)
})
