import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export const targets = ['api', 'worker', 'tools'] as const
type Target = (typeof targets)[number]
export const source = 'https://github.com/morenoler/kontur-tasks'

export function imageName(target: Target, revision: string) {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Expected a full Git commit ID.')
  return `kontur-tasks-${target}:${revision}`
}

function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim()
}

export function currentRevision() {
  if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('Commit tracked changes first.')
  return git('rev-parse', '--verify', 'HEAD^{commit}')
}

export function releaseDir(revision: string) {
  return join('reports', 'release', revision)
}

type Image = {
  Id: string
  Os: string
  Architecture: string
  Config: { User: string; Labels: Record<string, string>; Cmd: string[]; Env: string[] }
}

export function imageEntry(target: Target) {
  return target === 'tools' ? 'dist/packages/db/src/migrate.js' : `dist/apps/${target}/src/main.js`
}

export function verifyImage(target: Target, revision: string, image: Image) {
  const name = imageName(target, revision)
  const { User, Labels, Cmd, Env } = image.Config
  const entry = imageEntry(target)
  if (
    !/^sha256:[a-f0-9]{64}$/.test(image.Id) ||
    image.Os !== 'linux' ||
    !/^[a-z0-9_]+$/.test(image.Architecture) ||
    Labels?.['org.opencontainers.image.title'] !== 'kontur-tasks-' + target ||
    Labels?.['org.opencontainers.image.revision'] !== revision ||
    Labels?.['org.opencontainers.image.version'] !== revision ||
    Labels?.['org.opencontainers.image.source'] !== source ||
    User !== 'node' ||
    JSON.stringify(Cmd) !== JSON.stringify(['node', entry]) ||
    !Env.includes('NODE_ENV=production') ||
    Env.some((pair) => !/^(PATH|NODE_VERSION|YARN_VERSION|NODE_ENV)=/.test(pair))
  )
    throw new Error(`Unexpected image configuration for ${name}.`)
  return { name, id: image.Id, platform: image.Os + '/' + image.Architecture, user: User, entry }
}

export function inspectRelease(revision: string) {
  const info = execFileSync(
    'docker',
    ['image', 'inspect', ...targets.map((target) => imageName(target, revision))],
    { encoding: 'utf8', windowsHide: true },
  )
  const images = JSON.parse(info) as Image[]
  if (images.length !== targets.length) throw new Error('Missing release images.')
  const result = targets.map((target, i) => verifyImage(target, revision, images[i]!))
  if (new Set(result.map((i) => i.platform)).size !== 1) throw new Error('Mixed image platforms.')
  return result
}

async function saveImages(revision: string) {
  const file = 'images.tar'
  const dest = join(releaseDir(revision), file)
  execFileSync(
    'docker',
    ['image', 'save', '--output', dest + '.tmp', ...targets.map((t) => imageName(t, revision))],
    { stdio: 'inherit', windowsHide: true },
  )
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(dest + '.tmp')) hash.update(chunk)
  await rename(dest + '.tmp', dest)
  return { file, sha256: hash.digest('hex') }
}

async function build() {
  const { values } = parseArgs({ options: { archive: { type: 'boolean' } } })
  const revision = currentRevision()
  const dir = releaseDir(revision)
  await mkdir(dir, { recursive: true })
  const path = join(dir, 'images.json')
  await writeFile(path, JSON.stringify({ revision, success: false }) + '\n')
  // Only tracked build inputs from this exact commit reach the Docker daemon.
  // No workspace, local credentials, reports or ignored assets in the context.
  const context = execFileSync(
    'git',
    [
      'archive',
      '--format=tar',
      revision,
      '--',
      'infra/Release.Dockerfile',
      'infra/Release.Dockerfile.dockerignore',
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'tsconfig.json',
      'tsconfig.build.json',
      'apps',
      'packages',
      'scripts/admin.ts',
      'scripts/objects.ts',
    ],
    { maxBuffer: 128 * 1024 * 1024, windowsHide: true },
  )
  for (const target of targets) {
    execFileSync(
      'docker',
      [
        'build',
        '--file',
        'infra/Release.Dockerfile',
        '--target',
        target,
        '--tag',
        imageName(target, revision),
        '--build-arg',
        'REVISION=' + revision,
        '-',
      ],
      { input: context, stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true },
    )
  }
  const images = inspectRelease(revision)
  const archive = values.archive ? await saveImages(revision) : undefined
  if (currentRevision() !== revision) throw new Error('Revision changed during image build.')
  const manifest = { revision, source, built_at: new Date().toISOString(), images, archive }
  await writeFile(path + '.tmp', JSON.stringify(manifest, null, 2) + '\n')
  await rename(path + '.tmp', path)
  console.log(path)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await build()
