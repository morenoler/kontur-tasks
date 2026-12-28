import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse } from 'yaml'
import { z } from 'zod'
import { linkedTest } from '../../scripts/spec-index.js'

function runNode(...args: string[]) {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  return spawnSync(process.execPath, ['--import', 'tsx', ...args], {
    encoding: 'utf8',
    env,
    timeout: 20_000,
  })
}

test('Q3-02 AC-Q3-01: an integrity check and strict release gate are different operations', () => {
  const check = runNode('scripts/coverage.ts', '--check', '--json')
  assert.equal(check.status, 0, check.stderr)
  const stats = JSON.parse(check.stdout)
  assert.equal(stats.requirements.total, 160)
  assert.equal(stats.checks.total, 76)
  assert.equal(stats.packages.total, 23)
  const summary = runNode('scripts/coverage.ts', '--summary', '--package', 'T00', '--json')
  assert.equal(summary.status, 0, summary.stderr)
  const pkg = JSON.parse(summary.stdout)
  assert.equal(pkg.requirements.total, 17)
  assert.equal(pkg.checks.total, 2)
  const gate = runNode('scripts/coverage.ts', '--package', 'T00')
  assert.equal(gate.status, pkg.complete ? 0 : 1, gate.stderr)
  if (!pkg.complete) assert.match(gate.stderr, /Приёмка не пройдена/)
  const invalid = runNode('scripts/coverage.ts', '--through', 'M9')
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /Неизвестный этап M9/)
})

test('Q3-02: the node:test reporter exports successful cases with project-relative links', () => {
  const file = 'tests/unit/spec-coverage.test.ts'
  const result = runNode(
    '--test',
    '--test-reporter=./scripts/spec-reporter.ts',
    '--test-reporter-destination=stdout',
    '--test-name-pattern=every passed row',
    file,
  )
  assert.equal(result.status, 0, result.stderr)
  const run = z
    .strictObject({
      success: z.literal(true),
      finished_at: z.iso.datetime(),
      tests: z.array(linkedTest).length(1),
    })
    .parse(JSON.parse(result.stdout))
  assert.equal(run.tests[0]?.file, file)
  assert.match(run.tests[0]!.name, /^Q3-02 AC-Q3-01/)
})

test('Q3-01 Q3-04 Q3-05 AC-Q3-01: handover includes ownership, workflow and mandatory gate commands', () => {
  const guide = readFileSync('docs/runbooks/implementation.md', 'utf8')
  const history = readFileSync('docs/progress.md', 'utf8')
  for (const reference of [
    'packages/contracts',
    'docs/coverage.json',
    'docs/progress.md',
    'docs/spec.md',
    'pnpm coverage:spec --summary',
    'pnpm coverage:spec --package T00',
    'pnpm coverage:spec --through M1',
  ]) {
    assert.ok(guide.includes(reference), reference)
  }
  assert.match(history, /T00/)
  const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
  const commands = z
    .array(z.object({ run: z.string().optional(), if: z.string().optional() }))
    .parse(ci.jobs.checks.steps)
    .filter((step) => !step.if || step.if === "matrix.target == 'server'")
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  let previous = -1
  for (const command of [
    'env:init --profile test',
    'db:migrate',
    'lint',
    'typecheck',
    'test:unit',
    'test:integration',
    'test:contract',
    'build',
    'coverage:spec --check',
  ]) {
    const index = commands.findIndex((step) => step.run === 'pnpm ' + command)
    assert.ok(index > previous, command)
    assert.ok(Object.hasOwn(manifest.scripts, command.split(' ')[0]!), command)
    previous = index
  }
  assert.match(ci.jobs.checks.services.postgres.image, /^postgres:17\.\d+-bookworm@sha256:[a-f0-9]{64}$/)
  assert.ok(ci.jobs.checks.env.POSTGRES_DB.endsWith('_test'))
})

test('Q1-08: CI measures server coverage and exercises each supported browser on both core journeys', () => {
  const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
  const checks = workflow.jobs.checks
  assert.equal(checks.strategy['fail-fast'], false)
  assert.deepEqual(checks.strategy.matrix.target, ['server', 'chromium', 'firefox', 'webkit'])
  const steps = z
    .array(z.object({ run: z.string().optional(), if: z.string().optional() }))
    .parse(checks.steps)
  assert.ok(
    steps.some((step) => step.run === 'pnpm coverage:code' && step.if === "matrix.target == 'server'"),
  )
  const browser = steps
    .filter((step) => !step.if || step.if === "matrix.target != 'server'")
    .map((step) => step.run)
  const build = browser.indexOf('pnpm build')
  assert.ok(build > browser.indexOf('pnpm env:init --profile test') && build > 0)
  assert.ok(browser.includes('pnpm exec playwright install --with-deps ${{ matrix.target }}'))
  for (const milestone of [
    'M0',
    'M1',
    'M2 --partial',
    'M3 --partial',
    'M4 --partial',
    'M5 --partial',
    'M6 --partial',
  ]) {
    const command = 'pnpm test:e2e --milestone ' + milestone + ' --browser ${{ matrix.target }} --reuse-build'
    assert.ok(browser.indexOf(command) > build, command)
  }
  assert.ok(
    browser.indexOf(
      'pnpm test:journeys --story AC-Q2-01 --story AC-Q2-03 --story AC-Q2-06 --browser ${{ matrix.target }} --reuse-build',
    ) > build,
  )
  assert.deepEqual(workflow.jobs.verify.needs, ['checks', 'release'])
  assert.equal(workflow.jobs.verify.if, 'always()')
  assert.equal(workflow.jobs.verify.steps[0].run, 'test "${{ needs.checks.result }}" = success')
})

test('Q3-06: the release check builds a clean deployment and a failed run blocks verification', () => {
  const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
  const release = z
    .array(z.object({ run: z.string().optional() }))
    .parse(workflow.jobs.release.steps)
    .map((step) => step.run)
  assert.ok(release.includes('pnpm install --frozen-lockfile'))
  const build = release.indexOf('pnpm release:build --archive')
  assert.ok(build > release.indexOf('pnpm install --frozen-lockfile'))
  assert.ok(release.indexOf('pnpm test:release') > build)
  assert.ok(release.indexOf('pnpm release:bundle') > release.indexOf('pnpm test:release'))
  assert.equal(workflow.jobs.verify.steps[1].run, 'test "${{ needs.release.result }}" = success')
})
