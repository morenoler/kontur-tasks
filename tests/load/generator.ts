import { execFileSync } from 'node:child_process'
import { availableParallelism, totalmem } from 'node:os'
import { text } from 'node:stream/consumers'
import { run } from './driver.js'
import type { Input } from './profile.js'
import type { Generator } from './transport.js'

// Dedicated child entry point. stdout carries only the handshake and result.
// The optional SSH mode uses this same protocol through an explicit host alias.
async function main() {
  let revision: string | null = null,
    dirty: boolean | null = null
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    revision = git('rev-parse', 'HEAD')
    dirty = !!git('status', '--porcelain')
  } catch {
    /* Source archives may not have repository metadata. */
  }
  const ready: Generator = {
    revision,
    dirty,
    node: process.version,
    platform: process.platform,
    cpus: availableParallelism(),
    ram_bytes: totalmem(),
  }
  process.stdout.write(JSON.stringify(ready) + '\n')
  const input = JSON.parse(await text(process.stdin)) as Input
  process.stdout.write(JSON.stringify(await run(input)) + '\n')
}
main().catch(() => {
  process.exitCode = 1
})
