import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { summarizeJourneys } from '../../scripts/release/evidence.js'
import { collectPackaged, collectJourneys, engines } from '../../scripts/release/journeys.js'
import { treeChecksum, checkWebBuild } from '../../scripts/web-build.js'
import { test } from 'node:test'
import { checkObservations, selectStories, storyRuns } from '../../scripts/journeys.js'
import { loadSpec } from '../../scripts/spec-index.js'

test('Q2-01 Q3-06: Q2 journeys use the specified milestone and each SHOP-42 starts in a new test database', () => {
  const spec = loadSpec(readFileSync('docs/spec.md', 'utf8'))
  const ids = selectStories()
  assert.deepEqual(
    ids,
    Object.values(spec.checks)
      .flat()
      .filter((id) => id.startsWith('AC-Q2-'))
      .sort(),
  )
  const runs = storyRuns(ids)
  for (const run of runs) assert.ok(spec.checks[run.milestone]?.includes(run.story!))
  for (const id of ids) {
    const views = runs.filter((run) => run.story === id).map((run) => run.viewport)
    assert.deepEqual(views, ['AC-Q2-01', 'AC-Q2-03'].includes(id) ? ['desktop', 'mobile'] : [undefined])
  }
  assert.deepEqual(selectStories(['AC-Q2-06', 'AC-Q2-03']), ['AC-Q2-03', 'AC-Q2-06'])
  assert.throws(() => selectStories(['AC-Q2-01', 'AC-Q2-01']))
  assert.throws(() => selectStories(['../outside']))
})

test('Q3-06 AC-Q3-02: missing, duplicated or mismatched browser observations cannot produce a complete report', () => {
  const ids = selectStories(['AC-Q2-03'])
  const desktop = {
    file: 'tests/e2e/q2-03.spec.ts',
    story: ids[0],
    name: 'AC-Q2-03: sprint',
    viewport: 'desktop',
    duration_ms: 12,
  }
  const mobile = { ...desktop, viewport: 'mobile' }
  assert.deepEqual(checkObservations(ids, [desktop, mobile]), [desktop, mobile])
  for (const rows of [
    [],
    [desktop],
    [mobile],
    [desktop, desktop, mobile],
    [desktop, { ...mobile, name: 'AC-Q2-03: another journey' }],
    [desktop, { ...mobile, name: 'AC-Q2-08' }],
    [desktop, { ...mobile, file: '../other.ts' }],
    [
      desktop,
      mobile,
      { ...desktop, file: 'tests/e2e/other.spec.ts' },
      { ...mobile, file: 'tests/e2e/other.spec.ts' },
    ],
    [desktop, { ...mobile, arbitrary: 'data' }],
    [desktop, { ...mobile, duration_ms: -1 }],
  ])
    assert.throws(() => checkObservations(ids, rows))
  assert.throws(() => checkObservations(selectStories(), [desktop, mobile]))
  assert.throws(() => checkObservations([], []))
  const agent = { story: 'AC-Q2-08', file: 'tests/e2e/m6-ai-agent.spec.ts', name: 'AC-Q2-08: review' }
  assert.throws(
    () =>
      checkObservations(
        ['AC-Q2-08'],
        [
          { ...desktop, ...agent },
          { ...mobile, ...agent },
        ],
      ),
    /m6-dialogues/,
  )
})

test('Q3-06: the published Q2 matrix covers both viewports on one build in every browser', () => {
  const matrix = JSON.parse(readFileSync('docs/verification/journeys.json', 'utf8')) as {
    revision: string
    dirty: boolean
    web_sha256: string
    runs: { command: string; started_at: string; finished_at: string; browser: string; passed: number }[]
    tests: {
      story: string
      file: string
      name: string
      duration_ms: Record<string, Record<string, number>>
    }[]
  }
  const { web_sha256 } = matrix
  assert.match(web_sha256, /^[a-f0-9]{64}$/)
  const inputs = matrix.runs.map(({ browser, started_at, finished_at }) => ({
    browser,
    started_at,
    finished_at,
    web_sha256,
    success: true,
    reuse_build: true,
    revision: matrix.revision,
    dirty: matrix.dirty,
    ids: selectStories(),
    tests: matrix.tests.flatMap(({ story, file, name, duration_ms }) =>
      ['desktop', 'mobile'].map((viewport) => ({
        story,
        file,
        name,
        viewport,
        duration_ms: duration_ms[viewport]![browser],
      })),
    ),
  }))
  assert.equal(matrix.dirty, false)
  assert.match(matrix.revision, /^[\da-f]{40}$/)
  assert.deepEqual(collectJourneys(inputs.toReversed()), matrix)
  const target = {
    revision: matrix.revision,
    archive_sha256: 'a'.repeat(64),
    platform: 'linux/amd64',
    images: {
      api: 'sha256:' + 'b'.repeat(64),
      worker: 'sha256:' + 'c'.repeat(64),
      tools: 'sha256:' + 'd'.repeat(64),
    },
    services: ['postgresql', 'rustfs'],
    test_peers: ['smtp', 'clamd', 'ollama'],
  }
  const deliveries = inputs.map(({ browser, started_at, finished_at, web_sha256, ids, tests }) => ({
    browser,
    started_at,
    finished_at,
    web_sha256,
    ids,
    tests,
    success: true,
    delivery: target,
  }))
  const delivered = collectPackaged(deliveries.toReversed(), target)
  assert.deepEqual(delivered.tests, matrix.tests)
  assert.deepEqual(delivered.delivery, target)
  for (const run of delivered.runs) {
    assert.equal(
      run.command,
      'pnpm test:journeys --delivery ' + matrix.revision + ' --browser ' + run.browser,
    )
    assert.equal(run.passed, matrix.tests.length * 2)
  }
  assert.throws(() => collectJourneys(deliveries))
  assert.throws(() => collectPackaged(inputs, target))
  assert.throws(
    () =>
      collectPackaged(
        deliveries.map((row) => ({
          ...row,
          tests: row.tests.map((test) => ({ ...test, name: test.name + ' altered' })),
        })),
        target,
      ),
    /match the supplied/,
  )
  for (const patch of [
    { success: false },
    { web_sha256: '0'.repeat(64) },
    { tests: [] },
    { revision: matrix.revision },
    { delivery: { ...target, platform: 'linux/arm64' } },
    { delivery: { ...target, archive_sha256: 'e'.repeat(64) } },
    { delivery: { ...target, test_peers: [] } },
    { delivery: { ...target, images: { ...target.images, api: target.images.tools } } },
  ])
    assert.throws(() => collectPackaged([{ ...deliveries[0], ...patch }, ...deliveries.slice(1)], target))
  const summary = summarizeJourneys(matrix)
  assert.equal(summary.stories, 8)
  assert.equal(summary.web_sha256, web_sha256)
  assert.equal(summary.passed, matrix.tests.length * 6)
  for (const update of [
    { dirty: true },
    { revision: null },
    { web_sha256: undefined },
    { tests: matrix.tests.slice(0, -1) },
    { build: null },
    { tests: matrix.tests.map((t) => ({ ...t, name: t.name + ' renamed' })) },
    { runs: matrix.runs.map((r) => ({ ...r, passed: r.passed + 1 })) },
    { runs: matrix.runs.map((r) => ({ ...r, exit_code: 1 })) },
    { runs: matrix.runs.map((r) => ({ ...r, command: 'unrelated' })) },
  ])
    assert.throws(() => summarizeJourneys({ ...matrix, ...update }))
  assert.deepEqual(
    matrix.runs.map((r) => r.browser),
    engines,
  )
  assert.ok(matrix.runs.every((r) => r.passed >= 18))
  const [first, second, third] = inputs
  assert.ok(first && second && third)
  for (const change of [
    { dirty: true },
    { revision: 'c'.repeat(40) },
    { web_sha256: 'd'.repeat(64) },
    { ids: first.ids.slice(1) },
    { finished_at: first.started_at },
    { browser: second.browser },
    { success: false },
    { tests: first.tests.slice(1) },
    { tests: first.tests.map((t) => ({ ...t, name: t.name + ' renamed' })) },
  ])
    assert.throws(() => collectJourneys([{ ...first, ...change }, second, third]))
  assert.throws(() => collectJourneys(inputs.slice(1)))
  assert.equal(collectJourneys(inputs.map((r) => ({ ...r, revision: null, dirty: null }))).revision, null)
})

test('Q3-06: reuse of a previous web build detects changes to names, inputs and output bytes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kontur-web-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'index.html')
  await writeFile(file, 'first')
  const original = treeChecksum(root)
  const actual = { inputs: 'd'.repeat(64), web_sha256: original }
  checkWebBuild(actual, structuredClone(actual))
  for (const saved of [null, {}, { ...actual, inputs: 'a'.repeat(64) }])
    assert.throws(() => checkWebBuild(actual, saved))
  await writeFile(file, 'other')
  const next = treeChecksum(root)
  assert.throws(() => checkWebBuild({ ...actual, web_sha256: next }, actual))
  await rename(file, file + '.old')
  assert.notEqual(treeChecksum(root), next)
})

test('Q3-06: an invalid extracted delivery exits with a diagnostic and drops stale combined results', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'kontur-incomplete-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const revision = 'c'.repeat(40)
  const dir = join(cwd, 'reports', 'delivery', revision)
  const profiles = join(dir, 'journeys')
  await mkdir(profiles, { recursive: true })
  const receipt = join(dir, 'acceptance.html')
  await writeFile(receipt, 'old')
  const summary = join(profiles, 'summary.json')
  await writeFile(summary, '{"success":true}')
  for (const engine of engines) await writeFile(join(profiles, engine + '.json'), '{}')
  const file = fileURLToPath(new URL('../../scripts/release/report-journeys.ts', import.meta.url))
  const cli = spawnSync(
    process.execPath,
    ['--import', import.meta.resolve('tsx'), file, '--delivery', revision],
    {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    },
  )
  assert.equal(cli.status, 1, cli.stderr)
  assert.match(cli.stderr, /Проверьте полные отчёты/)
  assert.deepEqual(JSON.parse(readFileSync(summary, 'utf8')), { success: false })
  assert.throws(() => readFileSync(receipt, 'utf8'), { code: 'ENOENT' })
})
