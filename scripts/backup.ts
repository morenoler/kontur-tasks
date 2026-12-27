import { runBackupCli } from '../packages/adapters/src/backup.js'

await runBackupCli('backup', process.argv.slice(2))
