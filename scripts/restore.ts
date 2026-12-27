import { runBackupCli } from '../packages/adapters/src/backup.js'

await runBackupCli('restore', process.argv.slice(2))
