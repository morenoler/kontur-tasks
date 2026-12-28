import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { physicalRecovery } from './recovery.js'
import { imageEntry, imageName, source, targets, type inspectRelease } from './images.js'

export const releaseChecks = [
  'migrations',
  'replay',
  'object_versioning',
  'production_profile',
  'tls',
  'secure_cookie',
  'origin_policy',
  'api',
  'assets',
  'metrics',
  'owner',
  'session',
  'project_create',
  'issue_replay',
  'stale_write',
  'worker',
  'journal_delivery',
  'pg_verifybackup',
  'named_restore_point',
  'pinned_object',
  'recovery_quarantine',
] as const

const stamp = z.iso.datetime()
const imageSet = z.array(
  z.strictObject({
    id: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    name: z.string(),
    platform: z.string(),
    user: z.literal('node'),
    entry: z.string(),
  }),
)
const descriptor = {
  revision: z.string().regex(/^[a-f0-9]{40}$/),
  images: imageSet,
}
const build = z.strictObject({
  ...descriptor,
  source: z.literal(source),
  built_at: stamp,
  archive: z.strictObject({
    file: z.literal('images.tar'),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
})
const smoke = z.strictObject({
  ...descriptor,
  started_at: stamp,
  finished_at: stamp,
  migrations: z.number().int().positive(),
  checks: z.array(z.string()),
  physical_recovery: physicalRecovery,
})

export type ExpectedImages = ReturnType<typeof inspectRelease> | 'before-load'

export function checkReports(
  revision: string,
  images: ExpectedImages,
  migrations: number,
  imageInput: unknown,
  smokeInput: unknown,
) {
  const a = build.safeParse(imageInput)
  const b = smoke.safeParse(smokeInput)
  if (!a.success || !b.success) throw new Error('Build the archive and run the release tests first.')
  // Before Docker is involved compare the two inventories with the declared
  // roles. For the rehearsal also verify the images installed in the daemon.
  const list = a.data.images
  if (
    a.data.revision !== revision ||
    b.data.revision !== revision ||
    !isDeepStrictEqual(list, b.data.images) ||
    list.length !== targets.length ||
    list.some((item, index) => {
      const target = targets[index]!
      return (
        item.name !== imageName(target, revision) ||
        item.entry !== imageEntry(target) ||
        !/^linux\/[a-z0-9_]+$/.test(item.platform) ||
        item.platform !== list[0]!.platform
      )
    }) ||
    (images !== 'before-load' && !isDeepStrictEqual(list, images)) ||
    b.data.migrations !== migrations ||
    !isDeepStrictEqual(b.data.checks, releaseChecks) ||
    Date.parse(a.data.built_at) > Date.parse(b.data.started_at) ||
    Date.parse(b.data.started_at) > Date.parse(b.data.physical_recovery.last_write_at) ||
    Date.parse(b.data.physical_recovery.reconciled_at) > Date.parse(b.data.finished_at)
  ) {
    throw new Error('Build and verification must identify the same revision, images and migration catalogue.')
  }
  return { build: a.data, smoke: b.data }
}

export function releaseTarget(build: ReturnType<typeof checkReports>['build']) {
  return {
    revision: build.revision,
    archive_sha256: build.archive.sha256,
    platform: build.images[0]!.platform,
    images: { api: build.images[0]!.id, worker: build.images[1]!.id, tools: build.images[2]!.id },
    services: ['postgresql', 'rustfs'],
    test_peers: ['smtp', 'clamd', 'ollama'],
  }
}

const reserved = /^(?:delivery|reports|coverage|test-results|playwright-report|dist|build)(?:\/|$)/i
const privateFile =
  /(?:^|\/)(?:\.local|node_modules|\.git|\.env[^/]*|.*\.(?:dump|backup|key|pem|p12|log|sqlite\w*))(?:\/|$)/i

// Refuse symlinks and submodules, as well as a tracked path shadowing generated delivery files.
export function sourceFiles(tree: string) {
  const paths = new Set<string>()
  const distinct = new Set<string>()
  for (const line of tree.split('\0')) {
    if (!line) continue
    const match = /^100(?:644|755) blob [a-f0-9]{40}\t([^\p{Cc}\\:]+)$/u.exec(line)
    const name = match?.[1]
    if (
      !name ||
      reserved.test(name) ||
      (name !== '.env.example' && privateFile.test(name)) ||
      name.split('/').some((part) => !part || part === '.' || part === '..') ||
      distinct.has(name.toLowerCase())
    )
      throw new Error('Unexpected source path or non-regular object in release tree.')
    paths.add(name)
    distinct.add(name.toLowerCase())
  }
  if (!paths.size) throw new Error('Empty release tree.')
  return paths
}
