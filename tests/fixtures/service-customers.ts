import { randomUUID } from 'node:crypto'
import { withTenant, type Db } from '../../packages/db/src/index.js'
import { smoke } from '../../packages/db/src/seed.js'
import { hashPassword } from '../../packages/domain/src/password.js'

export async function provisionCustomers(db: Db, password: string) {
  const customers = [
    { id: randomUUID(), email: 'customer@north.test', name: 'София Клиент' },
    { id: randomUUID(), email: 'second@north.test', name: 'Марк Клиент' },
  ] as const
  const rows = await Promise.all(
    customers.map(async (row) => ({
      ...row,
      password_hash: await hashPassword(password),
      email_verified_at: new Date(),
    })),
  )
  await withTenant(db, smoke.north, async (tx) => {
    await tx.insertInto('users').values(rows).execute()
    await tx
      .insertInto('memberships')
      .values(customers.map((c) => ({ tenant_id: smoke.north, user_id: c.id, role: 'customer' as const })))
      .execute()
  })
  return customers
}
