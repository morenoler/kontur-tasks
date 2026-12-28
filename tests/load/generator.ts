import { checkoutFacts } from '../../scripts/checkout.js'
import { availableParallelism, totalmem } from 'node:os'
import { text } from 'node:stream/consumers'
import { run } from './driver.js'
import type { Input } from './profile.js'
import type { Generator } from './transport.js'

// Dedicated child entry point. stdout carries only the handshake and result.
// The optional SSH mode uses this same protocol through an explicit host alias.
async function main() {
  const { revision, dirty } = checkoutFacts()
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
