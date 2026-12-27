import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { migrate } from '../../packages/db/src/migrate.js'
import { createDb } from '../../packages/db/src/index.js'
import { readConfig } from '../../packages/adapters/src/config.js'

/** One DB per fixture. A failed operation never cleans a shared schema. */
export async function temporaryDatabase(withSchema = true) {
  const name = 'kontur_' + randomBytes(9).toString('hex') + '_test'
  const identifier = pg.escapeIdentifier(name)
  const admin = new URL(process.env.TEST_DATABASE_ADMIN_URL ?? '')
  const app = new URL(process.env.TEST_DATABASE_URL ?? '')
  if (
    !admin.pathname.endsWith('_test') ||
    admin.pathname !== app.pathname ||
    admin.host !== app.host ||
    process.env.NODE_ENV !== 'test'
  )
    throw new Error('Expected isolated test settings')
  const manager = new pg.Client({ connectionString: admin.href, connectionTimeoutMillis: 5000 })
  admin.pathname = app.pathname = '/' + name
  const config = readConfig({ ...process.env, DATABASE_URL: app.href })
  const db = createDb(app.href)
  let created = false
  async function close() {
    try {
      await db.destroy()
      if (created) {
        await manager.query('DROP DATABASE ' + identifier + ' WITH (FORCE)')
        created = false
      }
    } finally {
      await manager.end()
    }
  }
  try {
    await manager.connect()
    await manager.query('CREATE DATABASE ' + identifier)
    created = true
    const upgrade = () => migrate(admin.href, app.href)
    if (withSchema) await upgrade()
    return {
      config,
      db,
      upgrade,
      close,
      manager,
      adminUrl: admin.href,
      async setAvailable(enabled: boolean) {
        await manager.query(
          'ALTER DATABASE ' + identifier + ' ALLOW_CONNECTIONS ' + (enabled ? 'true' : 'false'),
        )
        if (!enabled)
          await manager.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1', [
            name,
          ])
      },
    }
  } catch (e) {
    await close()
    throw e
  }
}
