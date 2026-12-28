// Mounted only into the one-off tools container sharing the test DB loopback.
import { randomUUID } from 'node:crypto'
import { readConfig } from './packages/adapters/src/config.js'
import { createDb } from './packages/db/src/index.js'
import { seedSmoke, smoke } from './packages/db/src/seed.js'
import { seedIssues } from './packages/db/src/seed-issues.js'
import { asMember } from './packages/domain/src/context.js'
import { setLimits } from './packages/domain/src/rate-limits.js'
import { provisionCustomers } from './tests/fixtures/service-customers.js'

const { VERIFY_PASSWORD: password, VERIFY_SHOP, VERIFY_SERVICE } = process.env
const config = readConfig()
if (
  process.env.DATABASE_ADMIN_URL ||
  config.NODE_ENV !== 'test' ||
  !/^postgresql:\/\/kontur_app:[a-f0-9]{64}@127\.0\.0\.1:5432\/kontur_release_test$/.test(
    config.DATABASE_URL,
  ) ||
  !password ||
  !/^[a-f0-9]{64}$/.test(password)
)
  throw new Error('Expected a disposable local Q2 database.')

const db = createDb(config.DATABASE_URL)
try {
  await seedSmoke(db, config, password)
  if (VERIFY_SHOP === '1') await seedIssues(db, config)
  if (VERIFY_SERVICE === '1') await provisionCustomers(db, password)
  await asMember(db, { tenant_id: smoke.north, user_id: smoke.anna, trace_id: randomUUID() }, (tx, ctx) =>
    setLimits(tx, ctx, { read: 1500, write: 300, search: 100 }, 1),
  )
  console.log('Journey fixture ready.')
} finally {
  await db.destroy()
}
