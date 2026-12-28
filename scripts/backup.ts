import { runBackupCli } from '../packages/adapters/src/backup.js'
import { randomUUID } from 'node:crypto'
import { recordBackupResult } from '../packages/adapters/src/monitor.js'

await runBackupCli('backup', process.argv.slice(2))
// Ошибка разбора команды не является попыткой резервного копирования.
if (Number(process.exitCode) !== 2) {
  const started = performance.now()
  try {
    await recordBackupResult(!Number(process.exitCode))
  } catch {
    const trace_id = randomUUID()
    console.error(
      JSON.stringify({
        time: new Date().toISOString(),
        severity: 'ERROR',
        trace_id,
        correlation_id: trace_id,
        operation: 'monitor.backups',
        duration_ms: Math.round(performance.now() - started),
        result: 'ERROR',
      }),
    )
    process.exitCode = 1
  }
}
