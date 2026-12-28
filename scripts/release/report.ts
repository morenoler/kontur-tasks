import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Entry } from '../../packages/db/src/catalog.js'
import { loadSpec, validateCoverage } from '../spec-index.js'
import { summarize } from '../spec-progress.js'
import { summarizeJourneys, summarizeRestore } from './evidence.js'
import { summarizeLoad } from './load-result.js'
import { checkReports, type ExpectedImages } from './manifest.js'
import { acceptancePage } from './acceptance-view.js'

export async function report(path: string, limit = 64 * 1024): Promise<unknown> {
  const info = await lstat(path)
  if (!info.isFile() || info.size > limit) throw new Error('Invalid release report file.')
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch {
    throw new Error('Unreadable release report.')
  }
}

export async function digest(stream: AsyncIterable<Buffer>) {
  const hash = createHash('sha256')
  for await (const chunk of stream) hash.update(chunk)
  return hash.digest('hex')
}

// The browser page and machine-readable report must use one validated snapshot.
export async function collectEvidence() {
  const text = await readFile('docs/spec.md', 'utf8')
  const spec = loadSpec(text)
  const { entries } = validateCoverage(spec, await report('docs/coverage.json', 16 * 1024 * 1024))
  return {
    text,
    entries,
    adapters: await readFile('docs/adapters.md', 'utf8'),
    summary: summarize(spec, entries),
    load: summarizeLoad(await report('docs/verification/load-full.json')),
    journeys: summarizeJourneys(await report('docs/verification/journeys.json')),
    restore: summarizeRestore(await report('docs/verification/restore.json')),
  }
}

export async function assembleReport(
  dir: string,
  revision: string,
  images: ExpectedImages,
  catalog: Entry[],
) {
  const { build, smoke } = checkReports(
    revision,
    images,
    catalog.length,
    await report(join(dir, 'images.json')),
    await report(join(dir, 'smoke.json')),
  )
  const tar = join(dir, build.archive.file)
  if (!(await lstat(tar)).isFile()) throw new Error('Expected a regular Docker image archive.')
  const evidence = await collectEvidence()
  const { entries, summary, load, journeys, restore } = evidence
  const status = {
    revision,
    built_at: build.built_at,
    tested_at: smoke.finished_at,
    summary,
    load,
    journeys,
    restore,
    physical_recovery: smoke.physical_recovery,
    adapters: 'docs/adapters.md',
    records: entries.map(
      ({ requirement, kind, milestone, package: pkg, state, revision: tested, open_questions }) => ({
        requirement,
        kind,
        milestone,
        package: pkg,
        state,
        tested_revision: tested,
        ...(open_questions.length ? { open_questions } : {}),
      }),
    ),
    evidence: 'docs/coverage.json',
    migrations: catalog.map(({ name, checksum }) => ({ name, checksum })),
  }
  const html = acceptancePage(evidence, { revision, dirty: false }, smoke)
  return { build, smoke, tar, status, html, evidence }
}

// The operator first checks the ZIP against a trusted SHA-256. After extraction
// these checks detect mixed files, changed image tags and stale evidence. No
// release image is loaded and no container is started by this function.
export async function verifiedDelivery(
  revision: string,
  images: ExpectedImages,
  catalog: Entry[],
  dir = 'delivery',
) {
  const { build, tar, status, html, smoke, evidence } = await assembleReport(dir, revision, images, catalog)
  if (!isDeepStrictEqual(await report(join(dir, 'report.json'), 2 * 1024 * 1024), status))
    throw new Error('The delivery report differs from the supplied evidence or migration catalogue.')
  const viewFile = join(dir, 'report.html')
  const info = await lstat(viewFile)
  if (!info.isFile() || info.size !== Buffer.byteLength(html) || (await readFile(viewFile, 'utf8')) !== html)
    throw new Error('The acceptance page differs from the supplied evidence.')
  if ((await digest(createReadStream(tar))) !== build.archive.sha256)
    throw new Error('The image archive differs from the delivery manifest.')
  return { status, build, smoke, evidence }
}

export async function checkDelivery(...args: Parameters<typeof verifiedDelivery>) {
  return (await verifiedDelivery(...args)).status
}
