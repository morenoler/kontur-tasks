import { randomUUID } from 'node:crypto'
import { JournalError, journalDirectory, recordProbe } from './journal.js'
import { SettingsError, probeSettings } from './probe.js'

const start = performance.now()
const operation = 'monitor.availability'
try {
  if (process.argv.length > 2)
    throw new SettingsError('Передайте настройки только через переменные окружения.')
  const item = await recordProbe(journalDirectory(), probeSettings())
  const failed = item.error !== null || item.logout === 'failed'
  console.log(
    JSON.stringify({
      ...item,
      time: item.started_at,
      severity: failed ? 'ERROR' : 'INFO',
      correlation_id: item.trace_id,
      operation,
      result: failed ? 'ERROR' : 'OK',
    }),
  )
  if (failed) process.exitCode = 1
} catch (error) {
  const trace_id = randomUUID()
  console.error(
    JSON.stringify({
      time: new Date().toISOString(),
      severity: 'ERROR',
      trace_id,
      correlation_id: trace_id,
      operation,
      duration_ms: Math.round(performance.now() - start),
      result: 'ERROR',
      message:
        error instanceof JournalError || error instanceof SettingsError
          ? error.message
          : 'Не удалось зарегистрировать проверку. Проверьте доступ к журналу.',
    }),
  )
  process.exitCode = 2
}
