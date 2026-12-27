import { spawnSync } from 'node:child_process'

const run = spawnSync(
  process.execPath,
  ['--env-file=.env.test', '--import', 'tsx', '--test', 'tests/integration/restore.test.ts'],
  { stdio: 'inherit', shell: false, windowsHide: true },
)
process.exitCode = run.status ?? 1
