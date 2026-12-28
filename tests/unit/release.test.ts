import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { zip } from '../fixtures/zip.js'
import { checkBundle } from '../../scripts/release/bundle.js'
import { checkReports, releaseChecks, sourceFiles } from '../../scripts/release/manifest.js'
import { readCatalog } from '../../packages/db/src/catalog.js'
import { assembleReport, checkDelivery } from '../../scripts/release/report.js'
import { compareSnapshots } from '../../scripts/release/recovery.js'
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

function sampleReports() {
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
    physical_recovery: {
      last_write_at: '2026-12-27T00:00:02.000Z',
      restore_point_at: '2026-12-27T00:00:02.300Z',
      reconciled_at: '2026-12-27T00:00:05.200Z',
      incident_at: '2026-12-27T00:00:03.000Z',
      rpo_ms: 1000,
      rto_ms: 2200,
      backup_verified: true,
      isolated: true,
      restored_version: 3,
      discarded_version: 4,
      object_bytes: 22,
      verified_previous_object: true,
      history: 3,
      active_members: 1,
      processed_events: 5,
      journal_position: 7,
      purges: 0,
      repeated_external_attempts: 0,
    },
  }
  return { images, build, smoke }
}

test('Q3-06: bundle requires matching images, archive, catalogue and all smoke checks after the build', () => {
  const { images, build, smoke } = sampleReports()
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
    { finished_at: '2026-12-27T00:00:04.000Z' },
  ])
    assert.throws(() => verify(build, { ...smoke, ...patch }), /same revision/)
  for (const patch of [
    { rpo_ms: 0 },
    { restore_point_at: '2026-12-27T00:00:01.000Z' },
    { incident_at: '2026-12-27T00:00:12.000Z' },
    { reconciled_at: '2026-12-27T00:00:05.201Z' },
    { rto_ms: 0 },
    { verified_previous_object: false },
    { isolated: false },
    { backup_verified: false },
    { restored_version: 4 },
    { file: 'ignored' },
    { repeated_external_attempts: 1 },
  ]) {
    assert.throws(() =>
      verify(build, { ...smoke, physical_recovery: { ...smoke.physical_recovery, ...patch } }),
    )
  }
  assert.throws(() => verify(build, { ...smoke, physical_recovery: undefined }))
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

test('Q3-06: before loading, matching manifests still require all three expected commands on one platform', () => {
  const { build, smoke, images } = sampleReports()
  const verify = (items: typeof images) =>
    checkReports(
      revision,
      'before-load',
      smoke.migrations,
      { ...build, images: items },
      { ...smoke, images: items },
    )
  assert.deepEqual(verify(images), { build, smoke })
  const [first] = images
  for (const change of [
    { name: 'latest' },
    { name: images[1]!.name },
    { entry: 'other.js' },
    { platform: 'linux/arm64' },
  ])
    assert.throws(() => verify([{ ...first!, ...change }, ...images.slice(1)]), /same revision/)
  assert.throws(() => verify(images.slice(1)), /same revision/)
  assert.throws(() => verify(images.map((item) => ({ ...item, platform: 'unknown' }))), /same revision/)
  assert.throws(
    () =>
      checkReports(revision, 'before-load', smoke.migrations, build, {
        ...smoke,
        images: images.toReversed(),
      }),
    /same revision/,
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

test('Q1-06 AC-Q1-02 Q3-06: recovery requires both edits, the prior file version and unchanged delivery state', () => {
  const key = '12345678-1234-4123-b123-123456789abc/quarantine/12345678-1234-4123-b123-123456789abc'
  const file = { key, version: 'old', sha256: '1'.repeat(64), bytes: 22 }
  const safe = {
    migrations: 72,
    issue_version: 3,
    history: 3,
    external_attempts: 1,
    processed: 4,
    position: 7,
    members: 1,
    purges: 0,
    fingerprint: 'b'.repeat(64),
    file,
    expected_text: true,
  }
  const later = {
    ...safe,
    issue_version: 4,
    history: 4,
    expected_text: false,
    fingerprint: 'd'.repeat(64),
    file: { ...file, version: 'new', sha256: '2'.repeat(64) },
  }
  const recovered = compareSnapshots(72, safe, later, structuredClone(safe))
  assert.deepEqual(recovered, safe)
  assert.throws(() => compareSnapshots(71, safe, later, safe))
  assert.throws(() => compareSnapshots(72, safe, safe, safe))
  assert.throws(() => compareSnapshots(72, safe, later, later))
  for (const patch of [
    { file: later.file },
    { file: { ...file, bytes: 2 } },
    { file: { ...file, sha256: 'private-marker' } },
    { history: 4 },
    { processed: 3 },
    { position: 8 },
    { expected_text: false },
    { members: 2 },
    { external_attempts: 2 },
    { purges: 1 },
    { fingerprint: later.fingerprint },
  ])
    assert.throws(
      () => compareSnapshots(72, safe, later, { ...safe, ...patch }),
      (e: unknown) => e instanceof Error && !e.message.includes('private-marker'),
    )
  for (const patch of [
    { expected_text: true },
    { history: safe.history },
    { issue_version: 5 },
    { fingerprint: safe.fingerprint },
    { file: { ...later.file, version: file.version } },
    { file: { ...later.file, sha256: file.sha256 } },
    { file: { ...later.file, key: '../different' } },
  ])
    assert.throws(() => compareSnapshots(72, safe, { ...later, ...patch }, safe))
})

test('Q3-06 AC-Q3-02: a receiver detects mixed migrations, misleading reports and changed image bytes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'delivered-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { images, build, smoke } = sampleReports()
  const catalog = await readCatalog()
  smoke.migrations = catalog.length
  const save = (file: string, data: unknown) => writeFile(join(dir, file), JSON.stringify(data))
  const contents = 'image bytes'
  build.archive.sha256 = createHash('sha256').update(contents).digest('hex')
  await save('images.json', build)
  await save('smoke.json', smoke)
  await writeFile(join(dir, build.archive.file), contents)
  const { status, html } = await assembleReport(dir, revision, images, catalog)
  assert.equal(status.migrations.length, catalog.length)
  assert.equal('sql' in status.migrations[0]!, false)
  assert.equal(status.journeys.stories, 8)
  assert.ok(status.journeys.passed >= 54)
  assert.ok(status.restore.objects > 0)
  assert.equal(status.records.length, status.summary.checks.total + status.summary.requirements.total)
  assert.equal(typeof status.load.reference_hardware, 'boolean')
  const file = 'report.json'
  const verify = () => checkDelivery(revision, images, catalog, dir)
  await save(file, status)
  const view = join(dir, 'report.html')
  assert.ok(html.includes(revision))
  assert.ok(html.replaceAll('\u202f', '').includes(smoke.physical_recovery.rto_ms + ' мс'))
  await writeFile(view, html)
  assert.deepEqual(await verify(), status)
  const offline = () => checkDelivery(revision, 'before-load', catalog, dir)
  assert.deepEqual(await offline(), status)
  await writeFile(view, html.replace('Q1-04', 'Q1-00'))
  await assert.rejects(verify(), /acceptance page/)
  await assert.rejects(offline(), /acceptance page/)
  await writeFile(view, html)
  const altered = catalog.map((row, i) => (i ? row : { ...row, checksum: '0'.repeat(64) }))
  await assert.rejects(checkDelivery(revision, images, altered, dir), /migration catalogue/)
  await save(file, { ...status, records: status.records.slice(1), summary: { ...status.summary, next: [] } })
  await assert.rejects(verify(), /report differs/)
  await save(file, status)
  await writeFile(join(dir, build.archive.file), contents + ' changed')
  await assert.rejects(verify(), /archive differs/)
  await assert.rejects(offline(), /archive differs/)
  await save('smoke.json', { revision, success: false })
  await assert.rejects(verify(), /release tests/)
})
