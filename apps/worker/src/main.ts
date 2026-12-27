import { setTimeout as wait } from 'node:timers/promises'
import { readConfig } from '../../../packages/adapters/src/config.js'
import { createDb, isDbReady } from '../../../packages/db/src/index.js'
const config = readConfig()
const db = createDb(config.DATABASE_URL, { max: 4 })
const abort = new AbortController()
const stop = () => abort.abort()
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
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
    await wait(3000, undefined, { signal: abort.signal }).catch(() => undefined)
  }
} finally {
  await db.destroy()
}
