import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openPromise } from 'yauzl'
import { readCatalog } from '../../packages/db/src/catalog.js'
import { loadSpec, validateCoverage } from '../spec-index.js'
import { summarize } from '../spec-progress.js'
import { currentRevision, inspectRelease, releaseDir } from './images.js'
import { checkReports, sourceFiles } from './manifest.js'
import { summarizeLoad } from './load-result.js'

const slash = (path: string) => path.split(sep).join('/')
const json = (input: unknown) => JSON.stringify(input, null, 2) + '\n'

async function report(path: string): Promise<unknown> {
  const info = await lstat(path)
  if (!info.isFile() || info.size > 64 * 1024) throw new Error('Invalid release report file.')
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch {
    throw new Error('Unreadable release report.')
  }
}

async function digest(stream: AsyncIterable<Buffer>) {
  const hash = createHash('sha256')
  for await (const chunk of stream) hash.update(chunk)
  return hash.digest('hex')
}

// Verify what actually went into the archive before publishing it. Do not extract any member.
export async function checkBundle(path: string, tracked: Set<string>, generated: Map<string, string>) {
  const expected = new Set([...tracked, ...generated.keys()])
  const archive = await openPromise(path, { strictFileNames: true, validateEntrySizes: true })
  try {
    for await (const item of archive.eachEntry()) {
      if (item.fileName.endsWith('/')) continue
      if (!expected.delete(item.fileName)) throw new Error('Unexpected or duplicate release file.')
      const checksum = generated.get(item.fileName)
      if (checksum && (await digest(await archive.openReadStreamPromise(item))) !== checksum) {
        throw new Error('Delivery file checksum mismatch: ' + item.fileName)
      }
    }
    if (expected.size) throw new Error('Missing files in release archive.')
  } finally {
    archive.close()
  }
}

async function bundle() {
  if (process.argv.length > 2) throw new Error('Usage: pnpm release:bundle')
  const revision = currentRevision()
  const dir = releaseDir(revision)
  const tracked = sourceFiles(
    execFileSync('git', ['ls-tree', '-r', '-z', '--full-tree', revision], {
      encoding: 'utf8',
      windowsHide: true,
    }),
  )
  const requiredFiles = [
    'pnpm-lock.yaml',
    'compose.migration.yaml',
    'compose.release.yaml',
    'docs/guide.md',
    'docs/admin.md',
    'docs/schema.md',
    'docs/architecture.md',
    'docs/permissions.md',
    'docs/adapters.md',
    'docs/coverage.json',
    'docs/api/openapi.json',
    'docs/api/examples.md',
    'docs/verification/journeys.json',
    'docs/verification/load-full.json',
    'docs/runbooks/release.md',
    'docs/runbooks/restore.md',
    'docs/runbooks/acceptance.md',
  ]
  for (const name of requiredFiles) if (!tracked.has(name)) throw new Error('Missing release file: ' + name)
  const catalog = (await readCatalog()).map(({ name, checksum }) => ({ name, checksum }))
  const folder = 'packages/db/migrations/'
  if (
    [...tracked].filter((name) => name.startsWith(folder) && name.endsWith('.sql')).length !==
      catalog.length ||
    catalog.some((item) => !tracked.has(folder + item.name))
  )
    throw new Error('Working migration catalogue differs from the release tree.')
  const { build, smoke } = checkReports(
    revision,
    inspectRelease(revision),
    catalog.length,
    await report(join(dir, 'images.json')),
    await report(join(dir, 'smoke.json')),
  )
  const images = join(dir, build.archive.file)
  if (!(await lstat(images)).isFile()) throw new Error('Expected a regular Docker image archive.')
  const spec = loadSpec(await readFile('docs/spec.md', 'utf8'))
  const { entries } = validateCoverage(spec, JSON.parse(await readFile('docs/coverage.json', 'utf8')))
  const status = {
    revision,
    built_at: build.built_at,
    tested_at: smoke.finished_at,
    summary: summarize(spec, entries),
    load: summarizeLoad(JSON.parse(await readFile('docs/verification/load-full.json', 'utf8'))),
    records: entries.map(({ requirement, kind, milestone, package: pkg, state, revision: tested }) => ({
      requirement,
      kind,
      milestone,
      package: pkg,
      state,
      tested_revision: tested,
    })),
    evidence: 'docs/coverage.json',
    migrations: catalog,
  }
  const stage = await mkdtemp(join(dir, 'bundle-'))
  try {
    const generated = new Map([['delivery/images.tar', build.archive.sha256]])
    const extras = [images]
    for (const [file, data] of [
      ['images.json', build],
      ['smoke.json', smoke],
      ['report.json', status],
    ] as const) {
      const text = json(data)
      const path = join(stage, file)
      await writeFile(path, text, { flag: 'wx' })
      extras.push(path)
      generated.set('delivery/' + file, createHash('sha256').update(text).digest('hex'))
    }
    const name = 'kontur-tasks-' + revision + '.zip'
    const staged = join(stage, name)
    execFileSync(
      'git',
      [
        'archive',
        '--format=zip',
        '-1',
        '--output=' + slash(staged),
        '--prefix=delivery/',
        ...extras.map((file) => '--add-file=' + slash(file)),
        '--prefix=',
        revision,
      ],
      { windowsHide: true, stdio: 'inherit' },
    )
    await checkBundle(staged, tracked, generated)
    const checksum = await digest(createReadStream(staged))
    if (currentRevision() !== revision) throw new Error('Revision changed during packaging.')
    await writeFile(staged + '.sha256', checksum + '  ' + name + '\n', { flag: 'wx' })
    const output = join(dir, name)
    await rename(staged, output)
    await rename(staged + '.sha256', output + '.sha256')
    console.log(output, checksum)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await bundle()
