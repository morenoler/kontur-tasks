import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { declaredTests } from '../spec-tests.js'
import type { releaseTarget } from './manifest.js'
import { z } from 'zod'
import { checkObservations, selectStories } from '../journeys.js'

export const engines = ['chromium', 'firefox', 'webkit'] as const

const profile = z.strictObject({
  success: z.literal(true),
  revision: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .nullable(),
  dirty: z.boolean().nullable(),
  web_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  reuse_build: z.boolean(),
  started_at: z.iso.datetime(),
  finished_at: z.iso.datetime(),
  browser: z.enum(engines),
  ids: z.array(z.string()),
  tests: z.array(z.unknown()),
})
export function collectJourneys(reports: unknown[]) {
  const runs = z.array(profile).length(engines.length).parse(reports)
  const { revision, dirty, web_sha256 } = runs[0]!
  if (dirty === true || (revision === null) !== (dirty === null)) {
    throw new Error('Run the complete journey suite on a clean checkout or an extracted release.')
  }
  const stories = selectStories()
  type Times = Record<'desktop' | 'mobile', Partial<Record<(typeof engines)[number], number>>>
  const results = new Map<string, { story: string; file: string; name: string; duration_ms: Times }>()
  const summary = engines.map((browser) => {
    const run = runs.find((r) => r.browser === browser)
    if (
      !run ||
      run.revision !== revision ||
      run.dirty !== dirty ||
      run.web_sha256 !== web_sha256 ||
      run.ids.join(',') !== stories.join(',') ||
      Date.parse(run.finished_at) <= Date.parse(run.started_at)
    )
      throw new Error('Incomplete Q2 evidence or inconsistent browser builds.')
    const tests = checkObservations(stories, run.tests)
    for (const { story, file, name, viewport, duration_ms } of tests) {
      const key = JSON.stringify([story, file, name])
      if (!results.has(key)) results.set(key, { story, file, name, duration_ms: { desktop: {}, mobile: {} } })
      results.get(key)!.duration_ms[viewport][browser] = duration_ms
    }
    return {
      browser,
      command: 'pnpm test:journeys ' + (run.reuse_build ? '--reuse-build ' : '') + '--browser ' + browser,
      started_at: run.started_at,
      finished_at: run.finished_at,
      exit_code: 0,
      passed: tests.length,
    }
  })
  const tests = [...results.values()]
  for (const test of tests) {
    if (Object.values(test.duration_ms).some((row) => engines.some((browser) => row[browser] === undefined)))
      throw new Error('The browser reports do not cover the same tests.')
  }
  const build = runs.every((run) => run.reuse_build) ? 'pnpm build' : null
  return { revision, dirty, web_sha256, build, runs: summary, tests }
}

type Identity = ReturnType<typeof releaseTarget>
const packagedProfile = profile
  .omit({ revision: true, dirty: true, reuse_build: true })
  .extend({ delivery: z.unknown() })

export function collectPackaged(raw: unknown[], expected: Identity) {
  const runs = z.array(packagedProfile).length(engines.length).parse(raw)
  const profiles = runs.map(({ delivery, ...observation }) => {
    if (!isDeepStrictEqual(expected, delivery)) throw new Error('Reports do not match the delivery.')
    // Use the same completeness checks, without claiming a Git checkout or local Vite build.
    return { ...observation, dirty: null, revision: null, reuse_build: false }
  })
  const summary = collectJourneys(profiles)
  for (const test of summary.tests) {
    if (!declaredTests(test.file, readFileSync(test.file, 'utf8')).has(test.name))
      throw new Error('Q2 evidence does not match the supplied browser scenarios.')
  }
  return {
    delivery: expected,
    web_sha256: summary.web_sha256,
    runs: summary.runs.map((r) => ({
      ...r,
      command: 'pnpm test:journeys --delivery ' + expected.revision + ' --browser ' + r.browser,
    })),
    tests: summary.tests,
  }
}

async function collect() {
  const {
    values: { delivery },
  } = parseArgs({ options: { delivery: { type: 'string' } } })
  if (delivery !== undefined && !/^[0-9a-f]{40}$/.test(delivery))
    throw new Error('Usage: pnpm report:journeys [--delivery <full-commit-id>]')
  const root = delivery ? 'reports/delivery/' + delivery + '/journeys' : 'reports/journeys'
  const file = root + '/summary.json'
  await mkdir(root, { recursive: true })
  await writeFile(file, JSON.stringify({ success: false }) + '\n')
  try {
    const raw = await Promise.all(
      engines.map(
        async (engine) => JSON.parse(await readFile(root + '/' + engine + '.json', 'utf8')) as unknown,
      ),
    )
    const summary = delivery
      ? collectPackaged(raw, await (await import('./packaged.js')).deliveryIdentity(delivery, 'before-load'))
      : collectJourneys(raw)
    await writeFile(file, JSON.stringify(summary, null, 2) + '\n')
  } catch {
    throw new Error('Проверьте полные отчёты трёх движков, набор историй, ревизию и сборку клиента.')
  }
  console.log(file)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await collect()
