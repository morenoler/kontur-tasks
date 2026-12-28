import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { zip } from '../fixtures/zip.js'
import { checkBundle } from '../../scripts/release/bundle.js'
import { checkReports, releaseChecks, sourceFiles } from '../../scripts/release/manifest.js'
import { imageName, targets, verifyImage } from '../../scripts/release/images.js'

const revision = 'af'.repeat(20)

function metadata(target: (typeof targets)[number]) {
  return {
    Id: 'sha256:' + '1a'.repeat(32),
    Os: 'linux',
    Architecture: 'amd64',
    Config: {
      User: 'node',
      Cmd: [
        'node',
        target === 'tools' ? 'dist/packages/db/src/migrate.js' : `dist/apps/${target}/src/main.js`,
      ],
      Env: ['NODE_ENV=production', 'NODE_VERSION=24.24.0', 'PATH=/usr/bin'],
      Labels: {
        'org.opencontainers.image.title': 'kontur-tasks-' + target,
        'org.opencontainers.image.source': 'https://github.com/morenoler/kontur-tasks',
        'org.opencontainers.image.revision': revision,
        'org.opencontainers.image.version': revision,
      },
    },
  }
}

test('Q3-06: all three runtime roles are tied to one exact commit and recorded without environment values', () => {
  for (const target of targets) {
    const image = metadata(target)
    assert.deepEqual(verifyImage(target, revision, image), {
      name: 'kontur-tasks-' + target + ':' + revision,
      id: image.Id,
      platform: 'linux/amd64',
      user: 'node',
      entry: image.Config.Cmd[1],
    })
  }
  for (const tag of ['latest', 'main', revision.slice(0, 12), '../' + revision, revision + '\n'])
    assert.throws(() => imageName('api', tag), /full Git/)
})

test('Q3-06: drifted images, privileged users and embedded configuration fail without exposing settings', () => {
  const good = metadata('api')
  for (const image of [metadata('worker'), { ...good, Id: 'unknown' }, { ...good, Os: 'windows' }])
    assert.throws(() => verifyImage('api', revision, image), /Unexpected image/)
  assert.throws(() => verifyImage('api', 'd'.repeat(40), good), /Unexpected image/)
  for (const change of [
    { User: 'root' },
    { Cmd: ['sh'] },
    { Env: [...good.Config.Env, 'SESSION_SECRET=example-sensitive'] },
    { Labels: { ...good.Config.Labels, 'org.opencontainers.image.version': 'latest' } },
  ]) {
    assert.throws(
      () => verifyImage('api', revision, { ...good, Config: { ...good.Config, ...change } }),
      (err: unknown) =>
        err instanceof Error &&
        err.message.includes('Unexpected image') &&
        !err.message.includes('example-sensitive'),
    )
  }
})

test('Q3-06: bundle requires matching images, archive, catalogue and all smoke checks after the build', () => {
  const images = targets.map((target) => verifyImage(target, revision, metadata(target)))
  const build = {
    revision,
    images,
    source: 'https://github.com/morenoler/kontur-tasks',
    built_at: '2026-12-27T00:00:00.000Z',
    archive: { file: 'images.tar', sha256: 'e'.repeat(64) },
  }
  const smoke = {
    revision,
    images,
    started_at: '2026-12-27T00:00:01.000Z',
    finished_at: '2026-12-27T00:00:09.000Z',
    migrations: 72,
    checks: releaseChecks,
  }
  const verify = (a: unknown, b: unknown) => checkReports(revision, images, smoke.migrations, a, b)
  assert.deepEqual(verify(build, smoke), { build, smoke })
  for (const patch of [
    { migrations: 71 },
    { revision: '0'.repeat(40) },
    { images: images.slice(1) },
    { images: images.map((item) => ({ ...item, id: 'sha256:' + 'b'.repeat(64) })) },
    { checks: releaseChecks.slice(1) },
    { checks: [...releaseChecks, 'unknown'] },
    { started_at: '2026-12-26T00:00:09.000Z' },
    { finished_at: build.built_at },
  ])
    assert.throws(() => verify(build, { ...smoke, ...patch }), /same revision/)
  for (const patch of [
    { archive: undefined },
    { archive: { file: '../other.tar', sha256: build.archive.sha256 } },
    { archive: { ...build.archive, sha256: 'bad' } },
    { configuration: 'private-marker' },
    { images: images.map((item) => ({ ...item, password: 'private-marker' })) },
  ])
    assert.throws(
      () => verify({ ...build, ...patch }, smoke),
      (reason: unknown) => reason instanceof Error && !reason.message.includes('private-marker'),
    )
})

test('Q3-06: release source inventory excludes local settings, reserved output paths and symlinks', () => {
  const row = (name: string, mode = '100644') => mode + ' blob ' + 'd'.repeat(40) + '\t' + name + '\0'
  const names = ['README.md', '.env.example', 'docs/guide.md', 'packages/db/migrations/001_initial.sql']
  const tree = names.map((name) => row(name)).join('')
  assert.deepEqual(sourceFiles(tree), new Set(names))
  for (const path of [
    '.env',
    '.env.local',
    '.env.test',
    'src/.env',
    'nested/private.key',
    'db/data.dump',
    'coverage/info',
    'dist/api.js',
    'reports/extra',
    'delivery/report.json',
    'x/node_modules/pkg',
    '../other',
    'd/../x',
    'src/.local/session.json',
    'readme.md',
    '\\host\\path',
    'C:/absolute',
    'entry\n.env',
  ])
    assert.throws(() => sourceFiles(tree + row(path)), /Unexpected source/)
  assert.throws(() => sourceFiles(tree + row('link', '120000')), /Unexpected source/)
  assert.throws(() => sourceFiles(''), /Empty/)
})

test('Q3-06: inspect the packaged files and the bytes of image tar without extraction', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kontur-zip-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'sample.zip')
  const tracked = new Set(['README.md'])
  const checksum = createHash('sha256').update('images').digest('hex')
  const generated = new Map([['delivery/images.tar', checksum]])
  const files = { 'README.md': 'doc', 'delivery/images.tar': 'images' }
  await writeFile(file, zip(files))
  await checkBundle(file, tracked, generated)
  await writeFile(file, zip({ ...files, 'delivery/images.tar': 'broken' }))
  await assert.rejects(checkBundle(file, tracked, generated), /checksum/)
  await writeFile(file, zip({ ...files, '.env': 'private' }))
  await assert.rejects(checkBundle(file, tracked, generated), /Unexpected/)
  await writeFile(file, zip({ 'README.md': 'doc' }))
  await assert.rejects(checkBundle(file, tracked, generated), /Missing files/)
})
