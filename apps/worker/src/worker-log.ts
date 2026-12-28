import { randomUUID } from 'node:crypto'

type WorkerEvent =
  | { operation: 'worker.readiness'; ready: boolean }
  | { operation: 'worker.cycle' | 'worker.jobs' | 'worker.ai'; processed?: number }

// Поля разрешены явно. Содержимое события, адрес получателя, токены,
// пути файлов и исключения адаптеров не передаются в журнал.
export function logWorker(started: number, event: WorkerEvent) {
  const trace_id = randomUUID()
  const check = event.operation === 'worker.readiness'
  const failed = !check && event.processed === undefined
  const severity = failed ? 'ERROR' : check && !event.ready ? 'WARN' : 'INFO'
  const log = failed ? console.warn : console.log
  log(
    JSON.stringify({
      time: new Date().toISOString(),
      severity,
      trace_id,
      correlation_id: trace_id,
      operation: event.operation,
      duration_ms: Math.max(0, Math.round(performance.now() - started)),
      result: failed ? 'ERROR' : check && !event.ready ? 'NOT_READY' : 'SUCCESS',
      ...(check ? { ready: event.ready } : failed ? {} : { processed: event.processed }),
    }),
  )
}
