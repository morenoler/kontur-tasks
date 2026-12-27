import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Db } from '../../db/src/index.js'
import { digest, keyed, lowerEmail, lockKey } from './session.js'
import { hashPassword } from './password.js'
import { Problem } from './errors.js'

export const linkToken = (secret: string, purpose: 'reset' | 'invite', id: string) =>
  keyed(secret, 'account:' + purpose, id)
export async function requestReset(db: Db, secret: string, email: string) {
  const normalized = lowerEmail(email)
  await db.transaction().execute(async (tx) => {
    await lockKey(tx, 'reset:' + normalized)
    const user = await tx
      .selectFrom('users')
      .select('id')
      .where('email', '=', normalized)
      .where('state', '=', 'ACTIVE')
      .where('email_verified_at', 'is not', null)
      .forUpdate()
      .executeTakeFirst()
    if (!user) return
    const recent = await tx
      .selectFrom('auth_tokens')
      .select('id')
      .where('user_id', '=', user.id)
      .where('purpose', '=', 'reset')
      .where('created_at', '>', sql<Date>`now()-interval '1 minute'`)
      .where('revoked_at', 'is', null)
      .executeTakeFirst()
    if (recent) return
    await tx
      .updateTable('auth_tokens')
      .set({ revoked_at: new Date() })
      .where('user_id', '=', user.id)
      .where('purpose', '=', 'reset')
      .where('revoked_at', 'is', null)
      .execute()
    const id = randomUUID()
    await tx
      .insertInto('auth_tokens')
      .values({
        id,
        user_id: user.id,
        purpose: 'reset',
        digest: digest(linkToken(secret, 'reset', id)),
        expires_at: new Date(Date.now() + 30 * 60000),
        revoked_at: null,
      })
      .execute()
  })
}
export async function resetPassword(db: Db, token: string, password: string) {
  const hash = digest(token)
  const target = await db
    .selectFrom('auth_tokens')
    .select('user_id')
    .where('digest', '=', hash)
    .where('revoked_at', 'is', null)
    .where('purpose', '=', 'reset')
    .where('expires_at', '>', sql<Date>`now()`)
    .executeTakeFirst()
  if (!target) throw new Problem('LINK_EXPIRED')
  const password_hash = await hashPassword(password)
  await db.transaction().execute(async (tx) => {
    const row = await tx
      .selectFrom('users')
      .select('id')
      .where('id', '=', target.user_id)
      .where('state', '=', 'ACTIVE')
      .forUpdate()
      .executeTakeFirst()
    if (!row) throw new Problem('LINK_EXPIRED')
    const now = new Date()
    const changed = await tx
      .updateTable('auth_tokens')
      .set({ revoked_at: now })
      .where('user_id', '=', target.user_id)
      .where('digest', '=', hash)
      .where('revoked_at', 'is', null)
      .where('purpose', '=', 'reset')
      .where('expires_at', '>', sql<Date>`clock_timestamp()`)
      .executeTakeFirst()
    if (changed.numUpdatedRows !== 1n) throw new Problem('LINK_EXPIRED')
    await tx
      .updateTable('users')
      .set({ password_hash, version: sql<string>`version + 1`, updated_at: now })
      .where('id', '=', target.user_id)
      .execute()
    await tx
      .updateTable('sessions')
      .set({ revoked_at: now })
      .where('user_id', '=', target.user_id)
      .where('revoked_at', 'is', null)
      .execute()
  })
}
