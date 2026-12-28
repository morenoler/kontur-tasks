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
const store = privateStore(config),
  scan = clamScanner(config)
// Job rows commit independently. Run them alongside event delivery so the idle
// delay of the file and mail queues does not apply to every imported row.
async function jobs() {
  while (!abort.signal.aborted) {
    let delay = 750
    try {
      if (await runJobBatch(db, { signal: abort.signal, steps: 20 })) continue
    } catch {
      delay = 3000
      if (!abort.signal.aborted)
        console.warn(
          JSON.stringify({
            time: new Date().toISOString(),
            severity: 'ERROR',
            operation: 'worker.jobs',
            result: 'ERROR',
          }),
        )
    }
    await wait(delay, undefined, { signal: abort.signal }).catch(() => undefined)
  }
}
const jobPump = jobs()
let ready: boolean | undefined
try {
  while (!abort.signal.aborted) {
    const healthy = await isDbReady(db)
    if (ready !== healthy) {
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
    let pause = 3000
    if (healthy) {
      try {
        const done =
          (await drainOnce(db, { signal: abort.signal })) +
          (await drainAccountMail(db, config, send)) +
          (await deliverDigests(db, new Date(), abort.signal)) +
          (await purgeIssues(db, abort.signal)) +
          (await processFiles(db, store, scan, abort.signal))
        pause = done > 0 ? 50 : 750
      } catch {
        if (!abort.signal.aborted)
          console.warn(
            JSON.stringify({
              time: new Date().toISOString(),
              severity: 'ERROR',
              operation: 'worker.cycle',
              result: 'ERROR',
            }),
          )
      }
    }
    await wait(pause, undefined, { signal: abort.signal }).catch(() => undefined)
  }
} finally {
  abort.abort()
  await jobPump
  store.close()
  await db.destroy()
}
