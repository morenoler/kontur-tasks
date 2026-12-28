import { rehearseRecovery } from './recovery.js'
import { checkDelivery } from './report.js'
import { releaseChecks } from './manifest.js'
import { localCertificate } from './tls.js'
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { readCatalog } from '../../packages/db/src/catalog.js'
import { currentRevision, inspectRelease, releaseDir } from './images.js'

const { values } = parseArgs({ options: { delivery: { type: 'string' } } })
const receiving = values.delivery !== undefined
const revision = values.delivery ?? currentRevision()
if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error('Expected a full commit ID from a trusted source.')
const dir = receiving ? join('reports', 'delivery', revision) : releaseDir(revision)
const file = join(dir, 'smoke.json')
const started_at = new Date().toISOString()
await mkdir(dir, { recursive: true })
// An aborted retry cannot leave a usable receipt from an earlier run.
await writeFile(file, JSON.stringify({ revision, started_at, success: false }) + '\n')
const images = inspectRelease(revision)
const catalog = await readCatalog()
if (receiving) {
  console.log('Checking delivered reports, migration checksums and image archive.')
  await checkDelivery(revision, images, catalog)
}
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
      WEB_ORIGIN: 'https://app.release.test:8443',
      API_HOST: '0.0.0.0',
      API_PORT: '3100',
      SESSION_SECRET: secret(),
      METRICS_TOKEN: secret(),
      MAIL_MODE: 'smtp',
      MAIL_FROM: 'noreply@release.test',
      SMTP_HOST: 'unconfigured',
      SMTP_PORT: '1025',
      CLAMAV_HOST: 'unconfigured',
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
    '--profile',
    'setup',
  ]
  return (command: string[], input?: string) => {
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
}

async function verify() {
  const compose = await isolatedCompose()
  try {
    console.log('Preparing disposable PostgreSQL and object storage.')
    compose(['up', '--detach', '--wait', '--wait-timeout', '90', 'db', 'objects', 'edge'])
    console.log('Checking the migration catalogue and replay.')
    const migrate = ['run', '--rm', '-T', 'migrate']
    const first = compose(migrate)
    if (
      !first.includes('Applied: ' + catalog.map((m) => m.name).join(', ')) ||
      !compose(migrate).includes('Database is up to date.')
    ) {
      throw new Error('Unexpected migration or replay result.')
    }
    console.log('Preparing a versioned bucket.')
    compose(['run', '--rm', '-T', 'tools'])
    console.log('Starting API and worker.')
    compose(['up', '--detach', '--wait', '--wait-timeout', '90', 'api', 'worker'])
    const probe = await readFile('infra/release-probe.mjs', 'utf8')
    const result = compose(['exec', '-T', 'api', 'node', '--input-type=module', '-'], probe)
    if (!result.includes('release probe passed')) throw new Error('Missing API probe result.')
    for (let i = 0; i < 20; i++) {
      const logs = compose(['logs', '--no-log-prefix', 'worker'])
      if (logs.includes('"severity":"ERROR"')) throw new Error('Worker reported an error.')
      if (
        logs
          .split('\n')
          .some((line) => line.includes('"operation":"worker.readiness"') && line.includes('"ready":true'))
      ) {
        compose([
          'exec',
          '-T',
          'worker',
          'node',
          '-e',
          'if(process.env.DATABASE_ADMIN_URL || process.env.VERIFY_TLS_KEY || process.env.NODE_ENV!=="production" || process.getuid()===0) process.exit(1)',
        ])
        return {
          migrations: catalog.length,
          checks: releaseChecks,
          physical_recovery: await rehearseRecovery(compose, catalog.length),
        }
      }
      await delay(500)
    }
    throw new Error('Worker did not report readiness.')
  } finally {
    console.log('Removing isolated release test services.')
    compose(['down', '--volumes', '--remove-orphans', '--timeout', '15'])
  }
}

try {
  const verified = await verify()
  if ((!receiving && currentRevision() !== revision) || !isDeepStrictEqual(images, inspectRelease(revision)))
    throw new Error('The release changed during verification.')
  await writeFile(
    file,
    JSON.stringify(
      { revision, images, started_at, finished_at: new Date().toISOString(), ...verified },
      null,
      2,
    ) + '\n',
  )
  console.log(file)
} finally {
  await rm(directory, { force: true, recursive: true })
}
