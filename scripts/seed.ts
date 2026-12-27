import { seedProjects } from '../packages/db/src/seed-projects.js'
import { parseArgs } from 'node:util'
import { readConfig } from '../packages/adapters/src/config.js'
import { createDb } from '../packages/db/src/index.js'
import { credentialsFile, seedSmoke } from '../packages/db/src/seed.js'

async function main() {
  const { values } = parseArgs({ options: { fixture: { type: 'string' } } })
  if (values.fixture !== 'smoke') {
    console.error('Укажите поддерживаемый набор командой pnpm db:seed --fixture smoke.')
    process.exitCode = 1
    return
  }
  const config = readConfig()
  const db = createDb(config.DATABASE_URL)
  try {
    await seedSmoke(db, config)
    await seedProjects(db, config)
    console.log(`Набор smoke подготовлен. При первом запуске пароли сохраняются в ${credentialsFile}.`)
  } finally {
    await db.destroy()
  }
}

main().catch((error: unknown) => {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  if (code === 'EEXIST') {
    console.error(
      `Файл ${credentialsFile} уже существует. Проверьте прежний набор и сохраните файл отдельно перед созданием новой базы.`,
    )
  } else {
    console.error(
      'Набор smoke недоступен. Проверьте локальный профиль, миграции и совпадения данных. Инструкция в docs/runbooks/accounts.md.',
    )
  }
  process.exitCode = 1
})
