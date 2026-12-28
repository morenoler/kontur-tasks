import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { readConfig } from '../packages/adapters/src/config.js'
import { createMailer } from '../packages/adapters/src/mail.js'
import { ServiceMonitor, collectMetrics, monitorDirectory } from '../packages/adapters/src/monitor.js'

const stop = new AbortController()
process.once('SIGINT', () => stop.abort())
process.once('SIGTERM', () => stop.abort())
const started = performance.now()
try {
  const config = readConfig()
  const origin = process.env.MONITOR_METRICS_ORIGIN || 'http://127.0.0.1:' + config.API_PORT
  const to = process.env.MONITOR_EMAIL
  const monitor = await ServiceMonitor.open({
    directory: monitorDirectory(),
    metrics: () => collectMetrics(origin, config.METRICS_TOKEN),
    ...(to ? { mail: { to, send: createMailer(config) } } : {}),
  })
  while (!stop.signal.aborted) {
    const cycle = performance.now()
    await monitor.poll()
    if (process.argv.includes('--once')) break
    await wait(Math.max(0, 30000 + cycle - performance.now()), undefined, { signal: stop.signal }).catch(
      () => undefined,
    )
  }
} catch {
  const trace_id = randomUUID()
  console.error(
    JSON.stringify({
      time: new Date().toISOString(),
      severity: 'ERROR',
      trace_id,
      correlation_id: trace_id,
      operation: 'monitor.state',
      duration_ms: Math.round(performance.now() - started),
      result: 'ERROR',
    }),
  )
  process.exitCode = 1
}
