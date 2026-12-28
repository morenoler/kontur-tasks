import { tickIncidentEscalations } from '../../../packages/domain/src/ops-escalations.js'
import { tickServiceSla } from '../../../packages/domain/src/service-sla.js'
import { aiRunner } from './ai.js'
import { sheetHandler } from './sheets.js'
import { logWorker } from './worker-log.js'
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
const handlers = config.sandbox
  ? {}
  : {
      'sheet-write': sheetHandler(db, config),
      ...integrationHandlers(db, config),
      ...channelHandlers(db, config.WEB_ORIGIN, send, browserPush(config)),
    }
const store = privateStore(config),
  scan = clamScanner(config)

// All loops check the migration catalogue before starting a batch. A busy
// import must not delay mail or event delivery, and vice versa.
async function poll(
  operation: 'worker.jobs' | 'worker.cycle' | 'worker.ai',
  run: () => Promise<number>,
  activeDelay: number,
) {
  const { signal } = abort
  let ready: boolean | undefined
  while (!signal.aborted) {
    const started = performance.now()
    const healthy = await isDbReady(db)
    if (signal.aborted) break
    if (operation === 'worker.cycle' && ready !== healthy) {
      ready = healthy
      logWorker(started, { operation: 'worker.readiness', ready })
    }
    let delay = 3000
    if (healthy) {
      try {
        const processed = await run()
        if (processed > 0) logWorker(started, { operation, processed })
        delay = processed > 0 ? activeDelay : 750
      } catch {
        if (!signal.aborted) logWorker(started, { operation })
      }
    }
    if (delay) await wait(delay, undefined, { signal }).catch(() => undefined)
  }
}

const runAi = aiRunner(db, config)
const inference = poll('worker.ai', () => runAi(abort.signal), 50)
const jobs = poll('worker.jobs', () => runJobBatch(db, { signal: abort.signal, steps: 20 }), 0)
try {
  await poll(
    'worker.cycle',
    async () =>
      (await drainOnce(db, { signal: abort.signal, handlers })) +
      (await drainAccountMail(db, config, send)) +
      (config.sandbox ? 0 : await deliverDigests(db, new Date(), abort.signal)) +
      (await processRules(db, new Date(), abort.signal)) +
      (await tickServiceSla(db)) +
      (await tickIncidentEscalations(db)) +
      (await purgeIssues(db, abort.signal)) +
      (await processFiles(db, store, scan, abort.signal)),
    50,
  )
} finally {
  abort.abort()
  await Promise.all([jobs, inference])
  store.close()
  await db.destroy()
}
