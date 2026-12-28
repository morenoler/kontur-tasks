import { readCatalog } from '../../packages/db/src/catalog.js'
import { checkDelivery } from './report.js'

const revision = process.argv[2]
if (process.argv.length !== 3 || !revision || !/^[0-9a-f]{40}$/.test(revision))
  throw new Error('Usage: pnpm release:check <full-commit-id>')

// Run only after verifying the original ZIP against a trusted checksum.
// This command must also work on an isolated host without Git or Docker.
const status = await checkDelivery(revision, 'before-load', await readCatalog())
console.log('Проверены материалы поставки ' + status.revision)
console.log('Сверены отчёты, архив образов и миграции (' + status.migrations.length + ').')
const pending = status.records.filter((row) => row.state !== 'passed').map((row) => row.requirement)
if (pending.length) console.log('Остаются открытыми ' + pending.join(', '))
console.log('После загрузки образов выполните pnpm test:release --delivery ' + revision)
