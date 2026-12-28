import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { checkoutFacts, finishedCheckout } from '../checkout.js'
import { collectEvidence } from './report.js'
import { acceptancePage } from './acceptance-view.js'

if (process.argv.length > 2) throw new Error('Usage: pnpm report:acceptance')
const output = 'reports/acceptance.html'
const temp = output + '.' + randomUUID()
const start = checkoutFacts()
const data = await collectEvidence()
const checkout = finishedCheckout(start)
const html = acceptancePage(data, checkout)
await mkdir('reports', { recursive: true })
try {
  await writeFile(temp, html, { flag: 'wx' })
  await rename(temp, output)
} finally {
  await rm(temp, { force: true })
}
console.log(output)
if (checkout.dirty !== false) console.log('Предпросмотр. Чистая ревизия Git не подтверждена.')
