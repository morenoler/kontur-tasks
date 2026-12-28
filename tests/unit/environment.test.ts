import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, copyFileSync, rmSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { initEnv } from '../../scripts/env.js'
import { acceptsOrigin, readConfig } from '../../packages/adapters/src/config.js'

test('A2-01 Q1-01: pinned local services and private reproducible environment, including copied example', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kontur-env-'))
  try {
    const file = join(dir, '.env')
    copyFileSync('.env.example', file)
    assert.ok(initEnv('local', dir, {}) > 0)
    const first = readFileSync(file, 'utf8')
    assert.equal(initEnv('local', dir, {}), 0)
    assert.equal(readFileSync(file, 'utf8'), first)
    const env = parseEnv(first)
    const config = readConfig(env)
    assert.equal(config.demo, false)
    assert.ok(acceptsOrigin(config, 'http://localhost:3000'))
    assert.ok(!acceptsOrigin(config, 'http://127.0.0.1:5000'))
    assert.ok(!acceptsOrigin(config, 'https://attacker.invalid'))
    initEnv('test', dir, {})
    const test = readConfig(parseEnv(readFileSync(join(dir, '.env.test'), 'utf8')))
    assert.equal(new URL(test.DATABASE_URL).password, new URL(config.DATABASE_URL).password)
    assert.notEqual(test.DATABASE_URL, config.DATABASE_URL)
    assert.notEqual(test.SESSION_SECRET, config.SESSION_SECRET)
    for (const override of [
      { DATABASE_URL: 'invalid' },
      { API_PORT: '0' },
      { METRICS_TOKEN: '' },
      { SESSION_SECRET: 'abc' },
      { WEB_ORIGIN: 'https://admin.example/login' },
      { S3_ENDPOINT: '' },
      { SMTP_PORT: '65536' },
      { NODE_ENV: 'production' },
      { API_HOST: '0.0.0.0', DEMO_ENABLED: 'true' },
    ]) {
      assert.throws(
        () => readConfig({ ...env, ...override }),
        (e) => e instanceof Error && !e.message.includes(config.SESSION_SECRET),
      )
    }
    const spec = parse(readFileSync('compose.yaml', 'utf8'))
    assert.deepEqual(Object.keys(spec.services).sort(), ['antivirus', 'db', 'mail', 'objects'])
    for (const service of Object.values(spec.services) as { image: string; ports: string[] }[]) {
      assert.match(service.image, /@sha256:[a-f0-9]{64}$/)
      assert.ok(service.ports.every((p) => p.startsWith('127.0.0.1:')))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Q1-01: initialization rejects an unsafe test database and incomplete mail credentials', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kontur-env-'))
  try {
    assert.throws(() => initEnv('test', dir, { CI: 'true', POSTGRES_DB: 'production' }))
    initEnv('local', dir, {})
    const env = parseEnv(readFileSync(join(dir, '.env'), 'utf8'))
    assert.throws(() => readConfig({ ...env, SMTP_USER: 'mail' }))
    assert.throws(() => readConfig({ ...env, NODE_ENV: 'production', MAIL_MODE: 'file' }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('X4-01: provider configuration requires a catalogue and isolated test transport', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kontur-ai-'))
  try {
    initEnv('local', dir, {})
    const env = parseEnv(readFileSync(join(dir, '.env'), 'utf8'))
    const local = {
      ...env,
      AI_OLLAMA_URL: 'http://127.0.0.1:11434',
      AI_OLLAMA_MODELS: 'company/model:2,custom',
    }
    initEnv('test', dir, {})
    const isolated = parseEnv(readFileSync(join(dir, '.env.test'), 'utf8'))
    const remote = { ...local, AI_OLLAMA_URL: 'https://ai.example.test', AI_OLLAMA_TOKEN: 'test-credential' }
    for (const change of [
      { AI_OLLAMA_URL: undefined },
      { AI_OLLAMA_URL: 'http://ai.example.test' },
      { AI_OLLAMA_URL: 'https://ai.example.test' },
      { AI_OLLAMA_URL: 'http://127.0.0.1:11434/path' },
      { AI_OLLAMA_MODELS: undefined },
      { AI_OLLAMA_MODELS: 'a, a' },
      { AI_OLLAMA_MODELS: 'x,' },
      { AI_OLLAMA_MODELS: 'x$' },
      { SANDBOX_ENABLED: 'true' },
      { ...remote, ...isolated },
      { ...remote, AI_OLLAMA_TOKEN: 'test-credential\n' },
    ])
      assert.throws(
        () => readConfig({ ...local, ...change }),
        (e) => e instanceof Error && !e.message.includes('test-credential'),
      )
    assert.equal(readConfig({ ...local, ...isolated }).AI_OLLAMA_URL, local.AI_OLLAMA_URL)
    assert.equal(readConfig(remote).AI_OLLAMA_MODELS, remote.AI_OLLAMA_MODELS)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
