import { seedSearch } from '../packages/db/src/seed-search.js'
import { seedIssues } from '../packages/db/src/seed-issues.js'
import { parseArgs } from 'node:util'
import { readConfig } from '../packages/adapters/src/config.js'
import { createDb } from '../packages/db/src/index.js'
import { credentialsFile, searchCredentialsFile, seedSmoke } from '../packages/db/src/seed.js'

async function main() {
  const { values } = parseArgs({ options: { fixture: { type: 'string' } } })
  if (values.fixture !== 'smoke' && values.fixture !== 'search') {
    console.error('Укажите поддерживаемый набор командой pnpm db:seed --fixture smoke или --fixture search.')
    process.exitCode = 1
    return
  }
  const config = readConfig()
  const db = createDb(config.DATABASE_URL)
  try {
    const search = values.fixture === 'search'
    if (search) await seedSearch(db, config)
    else {
      await seedSmoke(db, config)
      await seedIssues(db, config)
    }
    console.log(
      `Набор ${values.fixture} подготовлен. При первом запуске пароли сохраняются в ${search ? searchCredentialsFile : credentialsFile}.`,
    )
  } finally {
    await db.destroy()
  }
}

main().catch((error: unknown) => {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  if (code === 'EEXIST') {
    console.error(
      `Файл локальных учётных записей уже существует. Проверьте прежний набор и сохраните файл отдельно перед созданием новой базы.`,
    )
  } else {
    console.error(
      'Набор недоступен. Проверьте локальный профиль, миграции и совпадения данных. Инструкция в docs/runbooks/accounts.md.',
    )
  }
  process.exitCode = 1
})
