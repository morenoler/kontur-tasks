import { sheetHandler } from './sheets.js'
import { processRules } from './rules.js'
import { integrationHandlers } from './integrations.js'
import { channelHandlers } from './channels.js'
import { browserPush } from '../../../packages/adapters/src/web-push.js'
import { purgeIssues } from './deletions.js'
import { deliverDigests } from './digests.js'
import { processFiles } from './files.js'
import { privateStore } from '../../../packages/adapters/src/objects.js'
import { clamScanner } from '../../../packages/adapters/src/clamav.js'
import { createMailer } from '../../../packages/adapters/src/mail.js'
import { drainAccountMail } from './account-mail.js'
import { drainOnce } from './delivery.js'
import { runJobBatch } from './jobs.js'
import { setTimeout as wait } from 'node:timers/promises'
import { readConfig } from '../../../packages/adapters/src/config.js'
import { createDb, isDbReady } from '../../../packages/db/src/index.js'
const config = readConfig()
const db = createDb(config.DATABASE_URL, { max: 4 })
const abort = new AbortController()
const stop = () => abort.abort()
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
const send = createMailer(config)
const handlers = {
  'sheet-write': sheetHandler(db, config),
  ...integrationHandlers(db, config),
  ...channelHandlers(db, config.WEB_ORIGIN, send, browserPush(config)),
}
const store = privateStore(config),
  scan = clamScanner(config)

// Both loops check the migration catalogue before starting a batch. A busy
// import must not delay mail or event delivery, and vice versa.
async function poll(
  operation: 'worker.jobs' | 'worker.cycle',
  run: () => Promise<number>,
  activeDelay: number,
) {
  const { signal } = abort
  let ready: boolean | undefined
  while (!signal.aborted) {
    const healthy = await isDbReady(db)
    if (signal.aborted) break
    if (operation === 'worker.cycle' && ready !== healthy) {
      ready = healthy
      console.log(
        JSON.stringify({
          time: new Date().toISOString(),
          severity: ready ? 'info' : 'warn',
          operation: 'worker.readiness',
          ready,
        }),
      )
    }
    let delay = 3000
    if (healthy) {
      try {
        delay = (await run()) > 0 ? activeDelay : 750
      } catch {
        if (!signal.aborted)
          console.warn(
            JSON.stringify({ time: new Date().toISOString(), severity: 'ERROR', operation, result: 'ERROR' }),
          )
      }
    }
    if (delay) await wait(delay, undefined, { signal }).catch(() => undefined)
  }
}

const jobs = poll('worker.jobs', () => runJobBatch(db, { signal: abort.signal, steps: 20 }), 0)
try {
  await poll(
    'worker.cycle',
    async () =>
      (await drainOnce(db, { signal: abort.signal, handlers })) +
      (await drainAccountMail(db, config, send)) +
      (await deliverDigests(db, new Date(), abort.signal)) +
      (await processRules(db, new Date(), abort.signal)) +
      (await purgeIssues(db, abort.signal)) +
      (await processFiles(db, store, scan, abort.signal)),
    50,
  )
} finally {
  abort.abort()
  await jobs
  store.close()
  await db.destroy()
}
