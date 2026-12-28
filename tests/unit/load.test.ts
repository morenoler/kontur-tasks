import { sshArguments } from '../load/transport.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  distribution,
  measurements,
  percentile,
  profiles,
  pseudoRandom,
  summarize,
  weightedDeck,
} from '../load/profile.js'
import { endpoint } from '../load/client.js'

test('Q1-04: the full fixture and two adjacent decks match the acceptance mix', () => {
  const sizes = distribution('full')
  assert.equal(sizes.length, 100)
  assert.equal(
    sizes.reduce((s, n) => s + n, 0),
    100000,
  )
  assert.equal(Math.max(...sizes), 5000)
  assert.equal(
    sizes.reduce((s, n) => s + Math.floor(n / 10), 0),
    10000,
  )
  const random = pseudoRandom(314)
  const requests = [...weightedDeck(random, 0), ...weightedDeck(random, 1)]
  assert.deepEqual(
    Object.fromEntries(
      [...new Set(requests)].map((kind) => [kind, requests.filter((other) => other === kind).length]),
    ),
    { card: 16, list: 5, board: 5, search: 8, edit: 4, report: 2 },
  )
  const { sessions, warmup, seconds, csv } = profiles.full
  assert.deepEqual([sessions, warmup, seconds, csv], [100, 300, 1800, 10000])
})
test('Q1-04: nearest-rank p95, inclusive latency thresholds, missing SSE, no HTTP errors counted as successes', () => {
  assert.equal(percentile([], 0.95), null)
  assert.equal(percentile([2, 1, 4], 0.95), 4)
  const d = measurements()
  d.latency.card = Array.from({ length: 100 }, (_, n) => (n < 95 ? 349.9 : 600))
  let report = summarize(d, 4)
  assert.equal(report.metrics.find((v) => v.name === 'card')!.p95_ms, 350)
  assert.ok(report.metrics.find((v) => v.name === 'card')!.pass)
  assert.ok(report.rate_ok)
  d.latency.card.pop()
  d.errors['card:429'] = 1
  report = summarize(d, 4)
  assert.equal(report.success, 99)
  assert.equal(report.total, 100)
  assert.equal(report.failed, 0)
  assert.ok(!report.errors_ok && !report.rate_ok)
  d.latency.card = Array<number>(597).fill(5)
  d.errors = { 'card:500': 1, 'edit:timeout': 1, 'board:transport': 1 }
  assert.ok(!summarize(d, 4).errors_ok)
  d.latency.edit.push(50)
  d.writes.push({ id: 'id', version: 2 })
  assert.ok(summarize(d, 4).errors_ok)
  assert.ok(!summarize(d, 4).sse_complete)
  d.latency.sse.push(2500)
  assert.ok(summarize(d, 4).sse_complete)
})
test('Q1-04: the load generator accepts only a local server URL and an application path', () => {
  const user = { tenant: 'tenant', token: '', csrf: '' }
  const origin = 'http://127.0.0.1:2001'
  assert.equal(endpoint({ url: origin, origin }, user, '/events'), origin + '/api/v1/tenants/tenant/events')
  for (const url of [
    'https://example.invalid',
    'http://127.0.0.1:2001@example.invalid',
    'http://localhost:2001/test',
  ])
    assert.throws(() => endpoint({ url, origin }, user, '/events'))
  assert.throws(() => endpoint({ url: origin, origin }, user, 'http://example.invalid'))
})

test('Q1-04: remote mode accepts a host alias only and forwards just the allocated loopback API port', () => {
  const url = 'http://127.0.0.1:45838'
  for (const invalid of ['-F', 'x mail', '/home/path', 'x;uname', 'x@host', ''])
    assert.throws(() => sshArguments(invalid, url))
  for (const invalid of ['http://0.0.0.0:45555', 'http://127.0.0.1:22', 'http://127.0.0.1:99999'])
    assert.throws(() => sshArguments('fixture', invalid))
  const args = sshArguments('fixture', url)
  assert.equal(args[args.indexOf('-R') + 1], '127.0.0.1:45838:127.0.0.1:45838')
  assert.ok(args.includes('StrictHostKeyChecking=yes') && args.includes('BatchMode=yes'))
  assert.equal(args.at(-2), 'fixture')
  assert.ok(!args.at(-1)?.includes('fixture'))
})
