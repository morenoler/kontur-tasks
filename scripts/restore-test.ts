import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkoutFacts, finishedCheckout } from './checkout.js'
import { recoveryResult } from './restore-reporter.js'

const file = 'reports/restore.json'
const stage = { success: false, started_at: new Date().toISOString(), ...checkoutFacts() }
await mkdir('reports', { recursive: true })
await writeFile(file, JSON.stringify(stage) + '\n')
const tmp = await mkdtemp('reports/restore-')
try {
  const result = join(tmp, 'metrics.json')
  const run = spawnSync(
    process.execPath,
    [
      '--env-file=.env.test',
      '--import',
      'tsx',
      '--test',
      '--test-reporter=spec',
      '--test-reporter-destination=stdout',
      '--test-reporter=./scripts/restore-reporter.ts',
      '--test-reporter-destination=' + result,
      'tests/integration/restore.test.ts',
    ],
    { stdio: 'inherit', shell: false, windowsHide: true },
  )
  if (run.status !== 0) process.exitCode = run.status ?? 1
  else {
    const parsed = recoveryResult.safeParse(JSON.parse(await readFile(result, 'utf8')))
    if (!parsed.success) throw new Error('Incomplete results for recovery tests.')
    const output = {
      ...stage,
      ...finishedCheckout(stage),
      ...parsed.data,
      finished_at: new Date().toISOString(),
    }
    await writeFile(file, JSON.stringify(output, null, 2) + '\n')
    console.log(file)
  }
} finally {
  await rm(tmp, { recursive: true, force: true })
}
