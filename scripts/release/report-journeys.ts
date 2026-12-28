import { mkdir, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { invalidateReceipt } from './receipt-path.js'
import { deliveryIdentity } from './packaged.js'
import { report } from './report.js'
import { collectJourneys, collectPackaged, engines } from './journeys.js'

async function collect() {
  const {
    values: { delivery },
  } = parseArgs({ options: { delivery: { type: 'string' } } })
  if (delivery !== undefined && !/^[0-9a-f]{40}$/.test(delivery))
    throw new Error('Usage: pnpm report:journeys [--delivery <full-commit-id>]')
  const root = delivery ? 'reports/delivery/' + delivery + '/journeys' : 'reports/journeys'
  if (delivery) await invalidateReceipt(delivery)
  const file = root + '/summary.json'
  await mkdir(root, { recursive: true })
  await writeFile(file, JSON.stringify({ success: false }) + '\n')
  try {
    const raw = await Promise.all(engines.map((engine) => report(root + '/' + engine + '.json', 512 * 1024)))
    const summary = delivery
      ? collectPackaged(raw, await deliveryIdentity(delivery, 'before-load'))
      : collectJourneys(raw)
    await writeFile(file, JSON.stringify(summary, null, 2) + '\n')
  } catch {
    throw new Error('Проверьте полные отчёты трёх движков, набор историй, ревизию и сборку клиента.')
  }
  console.log(file)
}

await collect()
