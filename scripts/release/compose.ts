import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localCertificate } from './tls.js'
import type { JourneyFixture } from './journey-fixtures.js'

export type Compose = (command: string[], input?: string) => string

export async function withStack<T>(
  revision: string,
  run: (compose: Compose, certificate: string) => Promise<T>,
  fixture?: JourneyFixture,
) {
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error('Invalid release revision.')
  if (fixture) (await import('./journey-fixtures.js')).validateFixture(fixture)
  const project = 'kontur-verify-' + randomUUID()
  const directory = await mkdtemp(join(tmpdir(), project + '-'))

  async function settings(name: string, values: Record<string, string>) {
    const file = join(directory, name + '.env')
    await writeFile(
      file,
      Object.entries(values)
        .map(([k, v]) => k + '=' + v + '\n')
        .join(''),
      { mode: 0o600, flag: 'wx' },
    )
    return file
  }
  const secrets: string[] = []
  function secret() {
    const value = randomBytes(32).toString('hex')
    secrets.push(value)
    return value
  }
  async function isolatedCompose() {
    const tls = await localCertificate(directory)
    secrets.push(tls.key)
    const admin = secret()
    const data = '@db:5432/kontur_release_test'
    const DATABASE_URL = 'postgresql://kontur_app:' + secret() + data
    const S3_ACCESS_KEY = 'release-' + randomBytes(6).toString('hex')
    const S3_SECRET_KEY = secret()
    const token = fixture ? secret() : undefined
    const peers = fixture ? 'fixtures.release.test' : 'unconfigured'
    const env: NodeJS.ProcessEnv = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !/^(COMPOSE|KONTUR|VERIFY)_/i.test(name)),
      ),
      KONTUR_REVISION: revision,
      VERIFY_CERTIFICATE: tls.certificate,
      VERIFY_EDGE_FILE: await settings('edge', { VERIFY_TLS_KEY: tls.key }),
      KONTUR_RUNTIME_FILE: await settings('runtime', {
        DATABASE_URL,
        NODE_ENV: 'production',
        WEB_ORIGIN: fixture?.origin ?? 'https://app.release.test:8443',
        ...(token
          ? {
              INTEGRATION_MASTER_KEY: secret(),
              AI_OLLAMA_URL: 'https://fixtures.release.test:9444',
              AI_OLLAMA_MODELS: 'local-model:v1',
              AI_OLLAMA_TOKEN: token,
            }
          : {}),
        API_HOST: '0.0.0.0',
        API_PORT: '3100',
        SESSION_SECRET: secret(),
        METRICS_TOKEN: secret(),
        MAIL_MODE: 'smtp',
        MAIL_FROM: 'noreply@release.test',
        SMTP_HOST: peers,
        SMTP_PORT: '1025',
        CLAMAV_HOST: peers,
        S3_ACCESS_KEY,
        S3_SECRET_KEY,
        S3_ENDPOINT: 'https://objects.release.test:9443',
        S3_BUCKET: 'kontur-release-test',
      }),
      KONTUR_MIGRATION_FILE: await settings('migration', {
        DATABASE_URL,
        DATABASE_ADMIN_URL: 'postgresql://postgres:' + admin + data,
      }),
      VERIFY_DB_FILE: await settings('db', { POSTGRES_PASSWORD: admin }),
      VERIFY_OBJECTS_FILE: await settings('objects', {
        RUSTFS_ACCESS_KEY: S3_ACCESS_KEY,
        RUSTFS_SECRET_KEY: S3_SECRET_KEY,
      }),
    }
    if (fixture && token) {
      const { peerFiles } = await import('./journey-fixtures.js')
      secrets.push(fixture.password)
      Object.assign(env, await peerFiles(directory))
      env.VERIFY_PEERS_FILE = await settings('peers', { VERIFY_TLS_KEY: tls.key, VERIFY_CHAT_TOKEN: token })
      env.VERIFY_SEED_FILE = await settings('seed', {
        NODE_ENV: 'test',
        DATABASE_URL: DATABASE_URL.replace('@db:', '@127.0.0.1:'),
        SESSION_SECRET: secret(),
        METRICS_TOKEN: secret(),
        WEB_ORIGIN: fixture.origin,
        API_HOST: '127.0.0.1',
        API_PORT: '3100',
        MAIL_MODE: 'file',
        MAIL_FROM: 'fixture@release.test',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: '1025',
        CLAMAV_HOST: '127.0.0.1',
        S3_ENDPOINT: 'http://127.0.0.1:9000',
        S3_BUCKET: 'kontur-release-test',
        S3_ACCESS_KEY: 'fixture',
        S3_SECRET_KEY: secret(),
        VERIFY_PASSWORD: fixture.password,
        VERIFY_SHOP: fixture.shop ? '1' : '0',
        VERIFY_SERVICE: fixture.service ? '1' : '0',
      })
    }
    const args = [
      'compose',
      '--ansi',
      'never',
      '--project-name',
      project,
      '--env-file',
      await settings('empty', {}),
      '-f',
      'compose.release.yaml',
      '-f',
      'compose.migration.yaml',
      '-f',
      'infra/compose.verify.yaml',
      ...(fixture ? ['-f', 'infra/compose.journeys.yaml'] : []),
      '--profile',
      'setup',
    ]
    const compose: Compose = (command, input) => {
      const result = spawnSync('docker', [...args, ...command], {
        env,
        input,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 240000,
        maxBuffer: 4 * 1024 * 1024,
      })
      if (result.status !== 0) {
        let message = result.error?.message ?? result.stderr ?? ''
        for (const value of secrets) message = message.replaceAll(value, '[redacted]')
        throw new Error('compose ' + command[0] + ' failed. ' + message.slice(-1400))
      }
      return result.stdout
    }
    return { compose, certificate: tls.certificate }
  }
  try {
    const { compose, certificate } = await isolatedCompose()
    try {
      return await run(compose, certificate)
    } finally {
      console.log('Removing isolated release test services.')
      compose(['down', '--volumes', '--remove-orphans', '--timeout', '15'])
    }
  } finally {
    await rm(directory, { force: true, recursive: true })
  }
}
