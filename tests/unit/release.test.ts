import assert from 'node:assert/strict'
import { test } from 'node:test'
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
