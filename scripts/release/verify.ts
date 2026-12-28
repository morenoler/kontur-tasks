import { invalidateReceipt } from './receipt-path.js'
import { rehearseRecovery } from './recovery.js'
import { checkDelivery } from './report.js'
import { releaseChecks } from './manifest.js'
import { withStack } from './compose.js'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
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
if (receiving) await invalidateReceipt(revision)
// An aborted retry cannot leave a usable receipt from an earlier run.
await writeFile(file, JSON.stringify({ revision, started_at, success: false }) + '\n')
const images = inspectRelease(revision)
const catalog = await readCatalog()
if (receiving) {
  console.log('Checking delivered reports, migration checksums and image archive.')
  await checkDelivery(revision, images, catalog)
}

const verified = await withStack(revision, async (compose) => {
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
})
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
