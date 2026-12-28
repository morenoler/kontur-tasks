import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { journalDirectory, readJournal, recordProbe } from '../../scripts/availability/journal.js'
import { availabilitySummary, calendarMonth } from '../../scripts/availability/month.js'
import {
  checkAvailability,
  observation,
  probeSettings,
  stages,
  type Observation,
} from '../../scripts/availability/probe.js'

const env = {
  AVAILABILITY_ORIGIN: 'https://probe.example.test',
  AVAILABILITY_TENANT_ID: randomUUID(),
  AVAILABILITY_PROJECT_ID: randomUUID(),
  AVAILABILITY_USER_ID: randomUUID(),
  AVAILABILITY_EMAIL: 'monitor@example.test',
  AVAILABILITY_PASSWORD: randomUUID(),
}
const config = probeSettings(env)
const target = config.target
const now = new Date('2026-04-01T00:00:00Z')
const month = calendarMonth('2026-03', 'Europe/Moscow', now)

function sample(time: number, failed = false): Observation {
  return {
    target,
    trace_id: randomUUID(),
    started_at: new Date(time).toISOString(),
    duration_ms: 80,
    steps: stages.map((stage) => ({ stage, duration_ms: 15 })),
    error: failed ? { stage: 'verify', reason: 'mismatch', status: null } : null,
    logout: 'ok',
  }
}
async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'availability-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  return dir
}

test('Q1-06 Q1-05: probe accepts HTTPS or loopback only and never prints credential values', () => {
  for (const value of [
    'http://outside.test',
    'https://other.test/path',
    'https://user:secret@example.test',
    'https://example.test?password=secret',
    'http://127.0.0.1.example.test',
    'invalid secret',
  ]) {
    assert.throws(
      () => probeSettings({ ...env, AVAILABILITY_ORIGIN: value }),
      (e: Error) =>
        e.message.includes('AVAILABILITY_ORIGIN') &&
        !e.message.includes(value) &&
        !e.message.includes('secret'),
    )
  }
  assert.throws(() => journalDirectory('  '))
  assert.equal(
    config.target,
    probeSettings({
      ...env,
      AVAILABILITY_PASSWORD: randomUUID(),
      AVAILABILITY_USER_ID: config.user.toUpperCase(),
    }).target,
  )
  assert.notEqual(config.target, probeSettings({ ...env, AVAILABILITY_ORIGIN: 'http://[::1]:4040' }).target)
})

test('Q1-06: no redirects, no response data in errors, timeout distinct from malformed input', async (t) => {
  let calls = 0
  const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    calls++
    assert.equal(options.redirect, 'manual')
    return new Response(env.AVAILABILITY_PASSWORD, {
      status: 307,
      headers: { location: 'https://outside.test' },
    })
  })
  const redirect = await checkAvailability(config, now)
  assert.equal(calls, 1)
  assert.deepEqual(redirect.error, { stage: 'login', reason: 'status', status: 307 })
  assert.equal(redirect.logout, 'no_session')
  fetch.mock.mockImplementation(async () => new Response(env.AVAILABILITY_PASSWORD))
  const malformed = await checkAvailability(config, now)
  assert.equal(malformed.error?.reason, 'response')
  fetch.mock.mockImplementation(async () => {
    throw new Error(env.AVAILABILITY_PASSWORD)
  })
  const network = await checkAvailability(config, now)
  assert.equal(network.error?.reason, 'network')
  const timeout = await checkAvailability(config, now, AbortSignal.abort())
  assert.equal(timeout.error?.reason, 'timeout')
  assert.ok(!JSON.stringify([redirect, malformed, network, timeout]).includes(env.AVAILABILITY_PASSWORD))
})

test('Q1-06: split a calendar month on real local midnights through DST, leap days and year changes', () => {
  assert.equal(month.start, Date.parse('2026-02-28T21:00:00Z'))
  assert.equal(month.end, Date.parse('2026-03-31T21:00:00Z'))
  const minutes = (m: string, zone: string) => {
    const p = calendarMonth(m, zone, new Date('2027-02-01T00:00Z'))
    return (p.end - p.start) / 60_000
  }
  assert.equal(minutes('2026-03', 'Europe/Berlin'), 31 * 1440 - 60)
  assert.equal(minutes('2026-10', 'Europe/Berlin'), 31 * 1440 + 60)
  assert.equal(minutes('2024-02', 'Asia/Kathmandu'), 29 * 1440)
  assert.equal(minutes('2026-12', 'UTC'), 31 * 1440)
  assert.throws(() => calendarMonth('2026-04', 'America/New_York', now), /не начался/)
  for (const m of ['2026-13', '2026-0', '2026-01/../x']) assert.throws(() => calendarMonth(m))
  for (const zone of ['unknown', '../../a', '+02:00', 'UTC"><script>'])
    assert.throws(() => calendarMonth('2026-03', zone, now))
})

test('Q1-06: the monthly 99.9 percent threshold is exact and only final with every minute recorded', () => {
  const items = Array.from({ length: 31 * 1440 }, (_, i) => sample(month.start + i * 60_000, i < 44))
  const atLimit = availabilitySummary(month, { target, items })
  assert.equal(atLimit.status, 'passed')
  assert.equal(atLimit.target_met, true)
  assert.equal(atLimit.intervals.length, 1)
  assert.equal(atLimit.intervals[0]?.minutes, 44)
  assert.equal(atLimit.steps[3]?.errors, 44)
  items[44] = sample(month.start + 44 * 60_000, true)
  const over = availabilitySummary(month, { target, items })
  assert.equal(over.status, 'failed')
  assert.equal(over.target_met, false)
  assert.equal(over.allowed_failed_minutes, 44)
  items.splice(15, 1)
  const gap = availabilitySummary(month, { target, items })
  assert.equal(gap.status, 'incomplete')
  assert.equal(gap.target_met, null)
  assert.deepEqual(
    gap.intervals.map((i) => [i.type, i.minutes]),
    [
      ['failed', 15],
      ['missing', 1],
      ['failed', 29],
    ],
  )
  const empty = availabilitySummary(month, { target, items: [] })
  assert.equal(empty.target_met, null)
  assert.equal(empty.observed_success_percent, null)
  assert.equal(empty.duration_p95_ms, null)
  assert.equal(empty.intervals[0]?.minutes, 44640)
})

test('Q1-06: current minute is pending, no double count, no implicit success on logout failure', () => {
  const partial = calendarMonth(month.month, month.zone, new Date(month.start + 20 * 60_000 + 59999))
  const items = Array.from({ length: 20 }, (_, i) => ({
    ...sample(month.start + i * 60_000),
    duration_ms: i + 1,
  }))
  items[0]!.logout = 'failed'
  const summary = availabilitySummary(partial, { target, items })
  assert.equal(summary.status, 'in_progress')
  assert.equal(summary.duration_p95_ms, 19)
  assert.equal(summary.logout_failures, 1)
  assert.deepEqual(summary.minutes, { ok: 20, missing: 0, failed: 0, pending: 44620, total: 44640 })
  assert.equal(summary.target_met, null)
  for (const invalid of [
    items[0]!,
    sample(month.start - 1),
    sample(partial.stop),
    { ...items[0]!, target: 'other' },
  ])
    assert.throws(() => availabilitySummary(partial, { target, items: [...items, invalid] }), /минута/)
  assert.throws(() => observation.parse({ ...items[0], steps: items[0]!.steps.slice(0, -1) }))
})

test('Q1-06: only one probe claims a UTC minute, and its result survives retries and process failure', async (t) => {
  const directory = await folder(t)
  let attempts = 0
  const run = (offset: number) =>
    recordProbe(directory, config, new Date(month.start + offset), async (_config, start) => {
      attempts++
      return sample(start.getTime(), true)
    })
  const attemptsTogether = await Promise.allSettled([run(0), run(30_000), run(59_999)])
  assert.equal(attemptsTogether.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(attempts, 1)
  await assert.rejects(run(100), /уже занята/)
  await assert.rejects(
    recordProbe(directory, config, new Date(month.start + 60_000), async () => {
      throw new Error('interrupted')
    }),
    /interrupted/,
  )
  await assert.rejects(run(60_001), /уже занята/)
  await run(120_000)
  await run(-1)
  await run(month.stop - month.start)
  const journal = await readJournal(directory, month.start, month.stop)
  assert.equal(journal.items.length, 2)
  assert.ok(journal.items.every((r) => r.error?.reason === 'mismatch'))
  const summary = availabilitySummary(month, journal)
  assert.deepEqual(
    summary.intervals.slice(0, 3).map((i) => i.type),
    ['failed', 'missing', 'failed'],
  )
  assert.equal(summary.minutes.failed, 2)
  assert.equal(attempts, 4)
  await assert.rejects(recordProbe(directory, { ...config, target: 'f'.repeat(64) }, now), /закреплён/)
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'site.json'), 'utf8')), { target })
})
test('Q1-06: malformed or mixed journal data is never folded into a monthly report', async (t) => {
  const directory = await folder(t)
  await recordProbe(directory, config, new Date(month.start), async () => sample(month.start))
  const file = join(directory, '2026-02-28', '2100.json')
  const read = () => readJournal(directory, month.start, month.stop)
  for (const content of [
    'invalid ' + config.password,
    '#'.repeat(5000),
    JSON.stringify({ ...sample(month.start), secret: config.password }),
    JSON.stringify({ ...sample(month.start), target: 'f'.repeat(64) }),
    JSON.stringify(sample(month.start + 60_000)),
  ]) {
    await writeFile(file, content)
    await assert.rejects(
      read,
      (error: Error) => !error.message.includes(config.password) && /Повреждён|совпадает/.test(error.message),
    )
  }
  await writeFile(file, '')
  await writeFile(join(directory, '2026-02-28', '2500.json'), '')
  await assert.rejects(read, /Неизвестный/)
  await writeFile(join(directory, 'site.json'), '')
  await assert.rejects(read, /привязка/)
})

test('Q1-06: no writes to an archived project, stale reads and failed logouts are both visible', async (t) => {
  const methods: string[] = []
  let archived = true
  let confirm = false
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    const method = opts.method
    methods.push(method!)
    if (url.endsWith('/login'))
      return Response.json(
        {
          user: { id: config.user },
          tenants: [{ id: config.tenant, role: 'member' }],
          csrf_token: 'private',
        },
        { headers: { 'set-cookie': 'kontur_session=value; HttpOnly' } },
      )
    if (url.endsWith('/logout')) return new Response(null, { status: 503 })
    if (method === 'PUT') return new Response(null, { status: 204 })
    return Response.json({
      id: config.project,
      favorite: confirm && methods.length > 2,
      archived_at: archived ? now.toISOString() : null,
    })
  })
  const first = await checkAvailability(config, now)
  assert.equal(first.error?.reason, 'project')
  assert.deepEqual(methods, ['POST', 'GET', 'POST'])
  assert.equal(first.logout, 'failed')
  archived = false
  methods.length = 0
  const second = await checkAvailability(config, now)
  assert.equal(second.error?.reason, 'mismatch')
  assert.deepEqual(methods, ['POST', 'GET', 'PUT', 'GET', 'POST'])
  assert.equal(second.logout, 'failed')
  confirm = true
  methods.length = 0
  const third = await checkAvailability(config, now)
  assert.equal(third.error, null)
  assert.equal(third.logout, 'failed')
  assert.ok(!JSON.stringify([first, second, third]).includes('private'))
})
