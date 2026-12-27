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
          (await runJobBatch(db, { signal: abort.signal }))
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
  await db.destroy()
}
