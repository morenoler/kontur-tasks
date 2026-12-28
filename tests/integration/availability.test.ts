import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { checkAvailability, probeSettings } from '../../scripts/availability/probe.js'

test('Q1-06 Q1-05: real login, private write, readback and logout only touch the dedicated account', async (t) => {
  const { server, config, db, password, login } = await apiFixture(t)
  await seedProjects(db, config)
  const origin = await server.listen({ host: '127.0.0.1', port: 0 })
  config.WEB_ORIGIN = origin
  const user = await login('ivan@north.test')
  const other = await login()
  const path = '/projects/' + smokeProjects.north
  const initial = (await user.send(path)).json()
  const before = (await other.send(path)).json().favorite
  const values = {
    AVAILABILITY_ORIGIN: origin,
    AVAILABILITY_EMAIL: 'ivan@north.test',
    AVAILABILITY_PASSWORD: password,
    AVAILABILITY_TENANT_ID: smoke.north,
    AVAILABILITY_PROJECT_ID: smokeProjects.north,
    AVAILABILITY_USER_ID: smoke.ivan,
  }
  const settings = probeSettings(values)
  const check = () => checkAvailability(settings, new Date())
  const first = await check()
  assert.equal(first.error, null, JSON.stringify(first.error))
  assert.equal(first.logout, 'ok')
  assert.deepEqual(
    first.steps.map((s) => s.stage),
    ['login', 'read', 'write', 'verify'],
  )
  assert.equal((await user.send(path)).json().favorite, !initial.favorite)
  assert.equal((await other.send(path)).json().favorite, before)
  const after = await check()
  assert.equal(after.error, null)
  assert.equal(after.logout, 'ok')
  assert.deepEqual((await user.send(path)).json(), initial)
  const record = JSON.stringify([first, after])
  for (const field of [
    password,
    origin,
    smoke.ivan,
    smoke.north,
    smokeProjects.north,
    values.AVAILABILITY_EMAIL,
    'kontur_session',
    'csrf_token',
    initial.name,
  ])
    assert.ok(!record.includes(field))
  const mismatch = await checkAvailability(
    probeSettings({ ...values, AVAILABILITY_USER_ID: smoke.anna }),
    new Date(),
  )
  assert.equal(mismatch.error?.reason, 'identity')
  assert.equal(mismatch.logout, 'ok')
  const elevated = await checkAvailability(
    probeSettings({ ...values, AVAILABILITY_USER_ID: smoke.anna, AVAILABILITY_EMAIL: 'anna@north.test' }),
    new Date(),
  )
  assert.equal(elevated.error?.reason, 'identity')
  assert.equal(elevated.logout, 'ok')
  const foreign = await checkAvailability(
    probeSettings({ ...values, AVAILABILITY_PROJECT_ID: smokeProjects.south }),
    new Date(),
  )
  assert.deepEqual(foreign.error, { stage: 'read', reason: 'status', status: 404 })
  assert.equal(foreign.logout, 'ok')
  assert.equal((await user.send(path)).json().favorite, initial.favorite)
  assert.equal((await other.send(path)).json().favorite, before)

  const cwd = await mkdtemp(join(tmpdir(), 'availability-cli-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const directory = join(cwd, 'minutes')
  const command = (name: string, args: string[], env: NodeJS.ProcessEnv) =>
    promisify(execFile)(
      process.execPath,
      ['--import', import.meta.resolve('tsx'), resolve('scripts/availability/' + name + '.ts'), ...args],
      { cwd, env: { ...process.env, AVAILABILITY_DIR: directory, ...env }, timeout: 30000 },
    )
  const checkRun = await command('check', [], values)
  const checkLog = JSON.parse(checkRun.stdout)
  assert.equal(checkLog.result, 'OK')
  assert.equal(checkLog.correlation_id, checkLog.trace_id)
  assert.equal(checkLog.logout, 'ok')
  assert.equal((await user.send(path)).json().favorite, !initial.favorite)
  const month = checkLog.started_at.slice(0, 7)
  const report = JSON.parse((await command('report', ['--month', month], {})).stdout)
  assert.equal(report.target_met, null)
  const summary = await readFile(join(cwd, report.summary), 'utf8')
  const page = await readFile(join(cwd, report.report), 'utf8')
  assert.equal(JSON.parse(summary).target, checkLog.target)
  assert.match(page, /Доступность сервиса/)
  assert.doesNotMatch(page, /<script|<iframe|<link|<img/i)
  for (const text of [password, origin, smoke.north, smoke.ivan, values.AVAILABILITY_EMAIL, initial.name])
    assert.ok(!(summary + page + checkRun.stdout + checkRun.stderr).includes(text))
})
