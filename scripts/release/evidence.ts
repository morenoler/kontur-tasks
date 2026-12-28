import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { selectStories } from '../journeys.js'
import { recoveryResult } from '../restore-reporter.js'
import { declaredTests } from '../spec-tests.js'
import { collectJourneys, engines } from './journeys.js'

const revision = z.string().regex(/^[a-f0-9]{40}$/)
const stamp = z.iso.datetime()
const clean = { revision, dirty: z.literal(false) }
const times = z.record(z.enum(engines), z.number().int().nonnegative())
const matrix = z.strictObject({
  ...clean,
  build: z.literal('pnpm build'),
  web_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  runs: z
    .array(
      z.strictObject({
        command: z.string(),
        browser: z.enum(engines),
        started_at: stamp,
        finished_at: stamp,
        exit_code: z.literal(0),
        passed: z.number().int().positive(),
      }),
    )
    .length(engines.length),
  tests: z.array(
    z.strictObject({
      story: z.string(),
      file: z.string().regex(/^tests\/e2e\/[a-z0-9-]+\.spec\.ts$/),
      name: z.string().min(1),
      duration_ms: z.strictObject({ desktop: times, mobile: times }),
    }),
  ),
})

// Rebuild the complete matrix before publishing a compact report. This checks the
// actual story files and viewport pairs, including both parts of AC-Q2-08.
export function summarizeJourneys(input: unknown) {
  const parsed = matrix.safeParse(input)
  if (!parsed.success) throw new Error('Missing or incomplete Q2 evidence.')
  const { revision, dirty, web_sha256, runs, tests } = parsed.data
  const ids = selectStories()
  const observations = runs.map(({ browser, started_at, finished_at }) => ({
    browser,
    started_at,
    finished_at,
    web_sha256,
    success: true,
    reuse_build: true,
    revision,
    dirty,
    ids,
    tests: tests.flatMap(({ story, file, name, duration_ms }) =>
      (['desktop', 'mobile'] as const).map((viewport) => ({
        story,
        file,
        name,
        viewport,
        duration_ms: duration_ms[viewport][browser],
      })),
    ),
  }))
  if (!isDeepStrictEqual(collectJourneys(observations), parsed.data))
    throw new Error('Inconsistent Q2 matrix.')
  for (const { file, name } of tests) {
    if (!declaredTests(file, readFileSync(file, 'utf8')).has(name))
      throw new Error('Missing Q2 test in the supplied source tree.')
  }
  return {
    revision,
    web_sha256,
    stories: ids.length,
    passed: runs.reduce((count, r) => count + r.passed, 0),
    runs,
    evidence: 'docs/verification/journeys.json',
  }
}

const restored = recoveryResult.extend({ ...clean, started_at: stamp, finished_at: stamp })
export function summarizeRestore(input: unknown) {
  const checked = restored.safeParse(input)
  if (!checked.success) throw new Error('Missing logical recovery evidence.')
  const { revision, started_at, finished_at, passed, metrics } = checked.data
  const start = Date.parse(started_at),
    end = Date.parse(finished_at),
    snapshot = Date.parse(metrics.snapshot_at)
  if (start >= end || snapshot < start || snapshot > end || metrics.rpo_ms + metrics.rto_ms > end - start)
    throw new Error('Inconsistent logical recovery measurements.')
  return { revision, started_at, finished_at, passed, ...metrics, evidence: 'docs/verification/restore.json' }
}
