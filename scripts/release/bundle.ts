import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openPromise } from 'yauzl'
import { readCatalog } from '../../packages/db/src/catalog.js'
import { assembleReport, digest } from './report.js'
import { currentRevision, inspectRelease, releaseDir } from './images.js'
import { sourceFiles } from './manifest.js'

const slash = (path: string) => path.split(sep).join('/')
const json = (input: unknown) => JSON.stringify(input, null, 2) + '\n'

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
    'docs/verification/restore.json',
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
  const {
    build,
    smoke,
    tar: images,
    status,
    html,
  } = await assembleReport(dir, revision, inspectRelease(revision), catalog)
  const stage = await mkdtemp(join(dir, 'bundle-'))
  try {
    const generated = new Map([['delivery/images.tar', build.archive.sha256]])
    const page = join(stage, 'report.html')
    await writeFile(page, html, { flag: 'wx' })
    generated.set('delivery/report.html', createHash('sha256').update(html).digest('hex'))
    const extras = [images, page]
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
