import pg from 'pg'
import { replayInQuarantine } from '../packages/adapters/src/deletion-journal.js'

const { DATABASE_ADMIN_URL: target, DATABASE_URL: app, DELETION_JOURNAL_URL: journal } = process.env
if (!target || !app || !journal || process.argv.length !== 3) {
  console.error(
    'Укажите закрытую БД, прикладной логин и источник журнала в окружении, имя целевой БД в аргументе.',
  )
  process.exitCode = 2
} else {
  try {
    const name = process.argv[2]!
    const url = new URL(target)
    const application = new URL(app)
    if (
      !/^[a-z][a-z0-9_]{0,62}$/.test(name) ||
      ['postgres', 'template0', 'template1'].includes(name) ||
      url.pathname !== '/' + name ||
      application.pathname !== url.pathname ||
      url.host !== application.host ||
      !application.username ||
      url.username === application.username ||
      (new URL(journal).host === url.host && new URL(journal).pathname === url.pathname)
    )
      throw Error()
    const client = new pg.Client({ connectionString: target, connectionTimeoutMillis: 10000 })
    try {
      await client.connect()
      await replayInQuarantine(client, decodeURIComponent(application.username), journal)
      console.log('Журнал применён. Доступ приложения остаётся закрытым.')
    } finally {
      await client.end()
    }
  } catch {
    console.error('Не удалось подтвердить журнал окончательных удалений. Сохраните карантин.')
    process.exitCode = 1
  }
}
