import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { parse } from 'yaml'
import { acceptsOrigin, readConfig } from '../../packages/adapters/src/config.js'
import { initSandbox } from '../../scripts/sandbox.js'
import { checkSandboxDatabase, sandboxModules } from '../../scripts/sandbox-start.js'

test('X3-04: каналы имеют разные ключи, сетевые пространства, образы, тома и флаги без доступа к окружению основной установки', async (t) => {
  const root = await mkdtemp(resolve(tmpdir(), 'kontur-sandbox-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const compose = await readFile('compose.sandbox.yaml', 'utf8')
  assert.throws(() => initSandbox('../main', '0.1.0', root))
  assert.throws(() => initSandbox('preview', 'latest', root))
  const setup = async (channel: string, version: string) => {
    const file = initSandbox(channel, version, root)
    const env = parseEnv(await readFile(file, 'utf8'))
    assert.throws(() => initSandbox(channel, version, root))
    const owner = (await readFile(resolve(root, '.local/sandbox', channel, 'owner.txt'), 'utf8')).trim()
    assert.equal(owner.length, 64)
    const rendered = compose.replace(/\$\{([A-Z0-9_]+)(?::\?[^}]*)?\}/g, (_token, name: string) => {
      assert.ok(name.startsWith('KONTUR_SANDBOX_'))
      assert.ok(env[name])
      return env[name]!
    })
    assert.ok(!rendered.includes(owner))
    const stack = parse(rendered, { merge: true })
    assert.equal(stack.networks.private.internal, true)
    assert.equal(stack.name, 'kontur-sandbox-' + channel)
    const { api, worker, init } = stack.services
    for (const [name, service] of Object.entries(stack.services) as [
      string,
      { networks: string[]; ports?: string[] },
    ][]) {
      assert.deepEqual(service.networks, ['private'])
      if (name !== 'api') assert.equal(service.ports, undefined)
    }
    assert.ok(api.ports[0].startsWith('127.0.0.1:'))
    assert.equal(api.image, worker.image)
    assert.equal(api.image, init.image)
    assert.equal(api.image, 'kontur-tasks-sandbox:' + channel + '-' + version)
    assert.ok(!api.environment.DATABASE_ADMIN_URL && !worker.environment.DATABASE_ADMIN_URL)
    assert.equal(api.secrets, undefined)
    assert.equal(worker.secrets, undefined)
    assert.equal(init.user, [process.getuid?.() ?? 1000, process.getgid?.() ?? 1000].join(':'))
    assert.deepEqual(init.cap_drop, ['ALL'])
    const config = readConfig(api.environment)
    assert.equal(config.RELEASE_CHANNEL, channel)
    assert.equal(new URL(config.WEB_ORIGIN).hostname, channel + '.localhost')
    assert.ok(acceptsOrigin(config, config.WEB_ORIGIN))
    for (const host of [
      '127.0.0.1',
      'localhost',
      channel === 'stable' ? 'preview.localhost' : 'stable.localhost',
    ]) {
      const alternate = config.WEB_ORIGIN.replace(channel + '.localhost', host)
      assert.equal(acceptsOrigin(config, alternate), false)
      assert.throws(() => readConfig({ ...api.environment, WEB_ORIGIN: alternate }))
    }
    assert.equal(config.sandbox, true)
    assert.equal(config.MAIL_MODE, 'file')
    checkSandboxDatabase(config, init.environment.DATABASE_ADMIN_URL)
    assert.throws(() =>
      checkSandboxDatabase(config, init.environment.DATABASE_ADMIN_URL.replace('@db', '@other')),
    )
    assert.throws(() =>
      readConfig({ ...api.environment, DATABASE_URL: api.environment.DATABASE_URL.replace('_sandbox', '') }),
    )
    assert.throws(() => readConfig({ ...api.environment, S3_BUCKET: 'work-data' }))
    assert.throws(() => sandboxModules('SANDBOX,INTEGRATIONS'))
    return {
      image: api.image,
      config,
      port: api.ports[0],
      owner,
      modules: sandboxModules(init.environment.SANDBOX_MODULES),
    }
  }
  const main = await setup('stable', '0.1.0'),
    test = await setup('preview', '0.2.0-rc.1')
  for (const key of [
    'DATABASE_URL',
    'S3_BUCKET',
    'SESSION_SECRET',
    'S3_SECRET_KEY',
    'METRICS_TOKEN',
  ] as const)
    assert.ok(test.config[key] !== main.config[key], key)
  assert.ok(main.owner !== test.owner)
  assert.notEqual(main.port, test.port)
  assert.notEqual(main.image, test.image)
  assert.notDeepEqual(main.modules, test.modules)
})
