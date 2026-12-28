import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { join } from 'node:path'
import { checkoutFacts, finishedCheckout } from '../checkout.js'
import { collectEvidence } from './report.js'
import { acceptancePage } from './acceptance-view.js'
import { readReceipt } from './receipt.js'
import { invalidateReceipt } from './receipt-path.js'

async function render() {
  const {
    values: { delivery },
  } = parseArgs({ options: { delivery: { type: 'string' } } })
  if (delivery !== undefined) {
    await invalidateReceipt(delivery)
    const { data, result, dir } = await readReceipt(delivery)
    return { dir, html: acceptancePage(data, { revision: delivery, dirty: false }, result), preview: false }
  }
  const start = checkoutFacts()
  const data = await collectEvidence()
  const checkout = finishedCheckout(start)
  return { dir: 'reports', html: acceptancePage(data, checkout), preview: checkout.dirty !== false }
}

const { dir, html, preview } = await render()
const output = join(dir, 'acceptance.html')
const temp = output + '.' + randomUUID()
await mkdir(dir, { recursive: true })
try {
  await writeFile(temp, html, { flag: 'wx' })
  await rename(temp, output)
} finally {
  await rm(temp, { force: true })
}
console.log(output)
if (preview) console.log('Предпросмотр. Чистая ревизия Git не подтверждена.')
