import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { sql, type Generated, type Selectable } from 'kysely'
import type { Me, Profile } from '../../contracts/src/types.js'
import { listUserTenants, type DB, type Db, type Tx } from '../../db/src/index.js'
import { checkVersion, Problem } from './errors.js'
import { canonicalJson } from './pagination.js'
import { verifyPassword } from './password.js'

declare module '../../db/src/index.js' {
  interface DB {
    profile_commands: {
      id: Generated<string>
      user_id: string
      key: string
      fingerprint: string
      profile: Profile
      expires_at: Generated<Date>
    }
  }
}
export const DAY = 24 * 3600 * 1000
export const sessionCookie = 'kontur_session'
export const lowerEmail = (s: string) => s.trim().toLowerCase()
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
export const keyed = (secret: string, context: string, value: string) =>
  createHmac('sha256', secret)
    .update(context + '\0' + value)
    .digest('base64url')
export const equal = (left: string, right: string) =>
  Buffer.byteLength(left) === Buffer.byteLength(right) &&
  timingSafeEqual(Buffer.from(left), Buffer.from(right))
export type SignedIn = { user_id: string; session_id: string; csrf_token: string; identity_org?: string }
export type NewSession = SignedIn & { token: string; expires_at: Date }

function profile(row: Selectable<DB['users']>): Profile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    locale: row.locale === 'en' ? 'en' : 'ru',
    timezone: row.timezone,
    preferences: row.preferences,
    version: Number(row.version),
  }
}
export async function identity(db: Db, session: SignedIn, override?: Profile): Promise<Me> {
  const row = await db
    .selectFrom('users')
    .selectAll()
    .where('id', '=', session.user_id)
    .where('state', '=', 'ACTIVE')
    .executeTakeFirst()
  if (!row) throw new Problem('UNAUTHENTICATED')
  const tenants = await listUserTenants(db, session.user_id)
  return {
    user: override ?? profile(row),
    tenants: tenants
      .filter((t) => !session.identity_org || t.id === session.identity_org)
      .map((t) => ({
        ...t,
        membership_version: Number(t.membership_version),
        access_revision: Number(t.access_revision),
      })),
    csrf_token: session.csrf_token,
  }
}
export async function editProfile(
  db: Db,
  logged: SignedIn,
  body: Partial<Pick<Profile, 'locale' | 'timezone' | 'name' | 'preferences'>>,
  version: number,
  key: string,
) {
  const fingerprint = digest(canonicalJson({ body, version }))
  const changed = await db.transaction().execute(async (tx) => {
    const row = await tx
      .selectFrom('users')
      .selectAll()
      .where('id', '=', logged.user_id)
      .where('state', '=', 'ACTIVE')
      .forUpdate()
      .executeTakeFirst()
    if (!row) throw new Problem('UNAUTHENTICATED')
    await tx
      .deleteFrom('profile_commands')
      .where('user_id', '=', logged.user_id)
      .where('expires_at', '<=', sql<Date>`now()`)
      .execute()
    const prior = await tx
      .selectFrom('profile_commands')
      .select(['profile', 'fingerprint'])
      .where('user_id', '=', logged.user_id)
      .where('key', '=', key)
      .executeTakeFirst()
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new Problem('KEY_REUSED')
      return prior.profile
    }
    checkVersion(row.version, version)
    const result = profile(
      await tx
        .updateTable('users')
        .set({
          ...body,
          preferences: body.preferences ? { ...row.preferences, ...body.preferences } : row.preferences,
          version: version + 1,
          updated_at: new Date(),
        })
        .where('id', '=', row.id)
        .returningAll()
        .executeTakeFirstOrThrow(),
    )
    await tx
      .insertInto('profile_commands')
      .values({ key, user_id: logged.user_id, fingerprint, profile: result })
      .execute()
    return result
  })
  return identity(db, logged, changed)
}

export async function createSession(
  tx: Tx,
  user_id: string,
  secret: string,
  identity_org?: string,
): Promise<NewSession> {
  const token = randomBytes(32).toString('base64url')
  const csrf_token = keyed(secret, 'csrf', token)
  const expires_at = new Date(Date.now() + 7 * DAY)
  const { id } = await tx
    .insertInto('sessions')
    .values({
      user_id,
      ...(identity_org ? { identity_org } : {}),
      digest: digest(token),
      csrf_digest: digest(csrf_token),
      expires_at,
      revoked_at: null,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  return { user_id, token, csrf_token, expires_at, session_id: id, ...(identity_org ? { identity_org } : {}) }
}
export async function authenticate(
  db: Db,
  token: string | undefined,
  secret: string,
): Promise<SignedIn | null> {
  if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return null
  const csrf_token = keyed(secret, 'csrf', token)
  const row = await db
    .updateTable('sessions')
    .set({ last_seen_at: sql<Date>`clock_timestamp()` })
    .where('digest', '=', digest(token))
    .where('csrf_digest', '=', digest(csrf_token))
    .where('revoked_at', 'is', null)
    .where('expires_at', '>', sql<Date>`clock_timestamp()`)
    .where('last_seen_at', '>', sql<Date>`clock_timestamp() - interval '12 hours'`)
    .where('user_id', 'in', db.selectFrom('users').select('id').where('state', '=', 'ACTIVE'))
    .returning(['id', 'user_id', 'identity_org'])
    .executeTakeFirst()
  return row
    ? {
        user_id: row.user_id,
        session_id: row.id,
        csrf_token,
        ...(row.identity_org ? { identity_org: row.identity_org } : {}),
      }
    : null
}
export async function logout(db: Db, session: SignedIn) {
  await db
    .updateTable('sessions')
    .set({ revoked_at: new Date() })
    .where('id', '=', session.session_id)
    .where('user_id', '=', session.user_id)
    .execute()
}
export async function lockKey(tx: Tx, label: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${label},1518))`.execute(tx)
}
export async function login(db: Db, secret: string, ip: string, email: string, password: string) {
  const normalized = lowerEmail(email)
  const subject = keyed(secret, 'throttle', ip + '\0' + normalized)
  const result = await db.transaction().execute(async (tx) => {
    await lockKey(tx, 'login:' + subject)
    const since = sql<Date>`clock_timestamp() - interval '15 minutes'`
    await tx
      .deleteFrom('login_attempts')
      .where('subject_digest', '=', subject)
      .where('attempted_at', '<=', since)
      .execute()
    const attempts = await tx
      .selectFrom('login_attempts')
      .select('attempted_at')
      .where('subject_digest', '=', subject)
      .orderBy('attempted_at', 'asc')
      .limit(10)
      .execute()
    if (attempts.length >= 10) {
      const seconds = Math.max(
        1,
        Math.ceil((attempts[0]!.attempted_at.getTime() + 900000 - Date.now()) / 1000),
      )
      throw new Problem('RATE_LIMITED', undefined, seconds)
    }
    const user = await tx
      .selectFrom('users')
      .select(['id', 'state', 'password_hash', 'email_verified_at'])
      .where('email', '=', normalized)
      .forShare()
      .executeTakeFirst()
    const valid = await verifyPassword(password, user?.password_hash ?? '')
    if (!valid || !user || user.state !== 'ACTIVE' || !user.email_verified_at) {
      await tx.insertInto('login_attempts').values({ subject_digest: subject }).execute()
      return null
    }
    await tx.deleteFrom('login_attempts').where('subject_digest', '=', subject).execute()
    return createSession(tx, user.id, secret)
  })
  if (!result) throw new Problem('UNAUTHENTICATED')
  return result
}
