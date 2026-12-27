import { sql } from 'kysely'
import { listActiveTenantIds, withTenant, type Db, type Tx } from '../../../packages/db/src/index.js'
import type { Config } from '../../../packages/adapters/src/config.js'
import type { Mailer } from '../../../packages/adapters/src/mail.js'
import { linkToken } from '../../../packages/domain/src/recovery.js'
import { digest, equal } from '../../../packages/domain/src/session.js'

type MailKind = 'invite' | 'reset'
async function claim(tx: Tx, kind: MailKind) {
  const now = new Date()
  const after = new Date(now.getTime() + 60000)
  if (kind === 'invite') {
    const row = await tx
      .selectFrom('invitations')
      .select(['id', 'email', 'digest', 'mail_attempt'])
      .where('mail_sent_at', 'is', null)
      .where('revoked_at', 'is', null)
      .where('accepted_at', 'is', null)
      .where('expires_at', '>', now)
      .where('mail_after', '<=', now)
      .where('mail_attempt', '<', 6)
      .orderBy('mail_after')
      .orderBy('id')
      .forUpdate()
      .skipLocked()
      .executeTakeFirst()
    if (!row) return
    await tx
      .updateTable('invitations')
      .set({ mail_attempt: row.mail_attempt + 1, mail_after: after })
      .where('id', '=', row.id)
      .execute()
    return row
  }
  const row = await tx
    .selectFrom('auth_tokens as a')
    .innerJoin('users as u', 'u.id', 'a.user_id')
    .select(['a.id', 'u.email', 'a.digest', 'a.mail_attempt'])
    .where('u.state', '=', 'ACTIVE')
    .where('a.purpose', '=', 'reset')
    .where('a.mail_sent_at', 'is', null)
    .where('a.revoked_at', 'is', null)
    .where('a.expires_at', '>', now)
    .where('a.mail_after', '<=', now)
    .where('a.mail_attempt', '<', 6)
    .orderBy('a.mail_after')
    .orderBy('a.id')
    .forUpdate('a')
    .skipLocked()
    .executeTakeFirst()
  if (!row) return
  await tx
    .updateTable('auth_tokens')
    .set({ mail_attempt: row.mail_attempt + 1, mail_after: after })
    .where('id', '=', row.id)
    .execute()
  return row
}

export async function drainAccountMail(db: Db, config: Config, send: Mailer) {
  let processed = 0
  for (const tenant of [null, ...(await listActiveTenantIds(db))]) {
    const kind = tenant ? 'invite' : 'reset'
    const transact = <T>(fn: (tx: Tx) => Promise<T>) =>
      tenant ? withTenant(db, tenant, fn) : db.transaction().execute(fn)
    const row = await transact((tx) => claim(tx, kind))
    if (!row) continue
    const secret = linkToken(config.SESSION_SECRET, kind, row.id)
    const url = config.WEB_ORIGIN + '/' + kind + '#token=' + secret
    const subject = tenant ? 'Приглашение в Контур задач' : 'Смена пароля в Контуре задач'
    let ok = false
    try {
      if (!equal(row.digest, digest(secret))) throw new Error('Expired secret')
      await send({
        id: row.id,
        to: row.email,
        subject,
        text:
          subject +
          '.\n\n' +
          url +
          '\n\nСсылка действует ' +
          (tenant ? '72 часа' : '30 минут') +
          ' с момента запроса. Если письмо пришло по ошибке, удалите его.',
      })
      ok = true
    } catch {
      console.warn(
        JSON.stringify({
          time: new Date().toISOString(),
          severity: 'WARN',
          operation: 'account.mail',
          result: 'ERROR',
          attempt: row.mail_attempt + 1,
        }),
      )
    }
    const delay = [1, 5, 30, 120, 600][row.mail_attempt] ?? 600
    const patch = ok ? { mail_sent_at: new Date() } : { mail_after: new Date(Date.now() + delay * 1000) }
    await transact((tx) =>
      tx
        .updateTable(tenant ? 'invitations' : 'auth_tokens')
        .set(patch)
        .where('id', '=', row.id)
        .where('mail_attempt', '=', row.mail_attempt + 1)
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', sql<Date>`clock_timestamp()`)
        .execute(),
    )
    processed++
  }
  return processed
}
