import { randomBytes } from 'node:crypto'
import { sql } from 'kysely'
import type {} from '../../db/src/federation-schema.js'
import { withTenant, type Db, type Tx } from '../../db/src/index.js'
import type { SignInResponse } from '../../contracts/src/federation.js'
import { activeContext, type Context } from './context.js'
import { audit } from './audit.js'
import { Problem } from './errors.js'
import { createSession, digest, keyed, lockKey, type SignedIn } from './session.js'
import { requireFeature } from './features.js'
import { consumeLimit } from './rate-limits.js'

type Authenticator = {
  issuer: string
  client_id: string
  start(state: string, nonce: string, verifier: string): Promise<string>
  verify(
    response: SignInResponse,
    nonce: string,
    verifier: string,
  ): Promise<{ issuer: string; subject: string; email: string }>
}
type Attempt = {
  db: Db
  secret: string
  logged: SignedIn | null
  tenant_id: string
  trace_id: string
  client: Authenticator
}

function credentials(secret: string, state: string, browser: string) {
  const input = state + '\0' + browser
  return { nonce: keyed(secret, 'oidc-nonce', input), verifier: keyed(secret, 'oidc-verifier', input) }
}
async function allow(tx: Tx, tenant_id: string) {
  // Lock the active organisation while checking module policy. A concurrent
  // revocation can never race a newly minted session past its invalidation.
  const active = await tx
    .selectFrom('tenants')
    .select('id')
    .where('id', '=', tenant_id)
    .where('state', '=', 'ACTIVE')
    .forShare()
    .executeTakeFirst()
  if (!active) throw new Problem('NOT_FOUND')
  await requireFeature(tx, { tenant_id }, 'IDENTITY')
}
export async function beginSignIn(attempt: Attempt, mode: 'link' | 'login') {
  const { db, tenant_id, logged, trace_id, secret, client } = attempt
  if ((mode === 'link') !== Boolean(logged) || logged?.identity_org) throw new Problem('FORBIDDEN')
  if (logged) await consumeLimit(db, { tenant_id, user_id: logged.user_id, trace_id }, 'write')
  const state = tenant_id + '.' + randomBytes(32).toString('base64url')
  const browser = randomBytes(32).toString('base64url')
  const { nonce, verifier } = credentials(secret, state, browser)
  const url = await client.start(state, nonce, verifier)
  await withTenant(db, tenant_id, async (tx) => {
    await allow(tx, tenant_id)
    if (logged) await activeContext(tx, { tenant_id, user_id: logged.user_id, trace_id })
    await tx
      .deleteFrom('oidc_attempts')
      .where('expires_at', '<=', sql<Date>`clock_timestamp()`)
      .execute()
    const pending = await tx.selectFrom('oidc_attempts').select('id').limit(2000).execute()
    if (pending.length >= 2000) throw new Problem('RATE_LIMITED', [], 60)
    await tx
      .insertInto('oidc_attempts')
      .values({
        tenant_id,
        state_digest: digest(state),
        browser_digest: digest(browser),
        issuer: client.issuer,
        client_id: client.client_id,
        user_id: logged?.user_id ?? null,
        session_id: logged?.session_id ?? null,
      })
      .execute()
  })
  return { url, browser }
}

async function ensureLocalSession(tx: Tx, session: SignedIn) {
  const alive = await tx
    .selectFrom('sessions')
    .select('id')
    .where('id', '=', session.session_id)
    .where('user_id', '=', session.user_id)
    .where('revoked_at', 'is', null)
    .where('identity_org', 'is', null)
    .where('expires_at', '>', sql<Date>`clock_timestamp()`)
    .forShare()
    .executeTakeFirst()
  if (!alive) throw new Problem('UNAUTHENTICATED')
}

export async function completeSignIn(
  attempt: Attempt,
  browser: string | undefined,
  response: SignInResponse,
) {
  const { db, tenant_id, logged, trace_id, secret, client } = attempt
  if (!browser || !/^[a-zA-Z0-9_-]{43}$/.test(browser) || !response.state.startsWith(tenant_id + '.'))
    throw new Problem('UNAUTHENTICATED')
  // A state is consumed exactly once, even when code exchange or local
  // authorisation fails. Never hold a database lock during an HTTP request.
  const claimed = await withTenant(db, tenant_id, async (tx) => {
    await allow(tx, tenant_id)
    return tx
      .deleteFrom('oidc_attempts')
      .where('tenant_id', '=', tenant_id)
      .where('state_digest', '=', digest(response.state))
      .where('browser_digest', '=', digest(browser))
      .where('issuer', '=', client.issuer)
      .where('client_id', '=', client.client_id)
      .where('expires_at', '>', sql<Date>`clock_timestamp()`)
      .returning(['user_id', 'session_id'])
      .executeTakeFirst()
  })
  if (
    !claimed ||
    claimed.user_id !== (logged?.user_id ?? null) ||
    claimed.session_id !== (logged?.session_id ?? null)
  )
    throw new Problem('UNAUTHENTICATED')
  const { nonce, verifier } = credentials(secret, response.state, browser)
  const claim = await client.verify(response, nonce, verifier)
  if (claim.issuer !== client.issuer) throw new Problem('UNAUTHENTICATED')
  return withTenant(db, tenant_id, async (tx) => {
    await allow(tx, tenant_id)
    if (logged) await ensureLocalSession(tx, logged)
    const person = await tx
      .selectFrom('users as u')
      .innerJoin('memberships as m', 'm.user_id', 'u.id')
      .select(['u.id', 'u.directory_owner', 'u.email_verified_at'])
      .where('m.tenant_id', '=', tenant_id)
      .where('m.state', '=', 'ACTIVE')
      .where('u.state', '=', 'ACTIVE')
      .where('u.form_service', '=', false)
      .where('u.email', '=', claim.email)
      .forShare()
      .executeTakeFirst()
    if (!person || (logged && (person.id !== logged.user_id || !person.email_verified_at)))
      throw new Problem('UNAUTHENTICATED')
    const user_id = person.id
    const ctx = await activeContext(tx, { tenant_id, user_id, trace_id })
    await lockKey(tx, 'oidc-link:' + tenant_id + ':' + user_id)
    const binding = await tx
      .selectFrom('oidc_links')
      .select(['id', 'issuer', 'subject'])
      .where('tenant_id', '=', tenant_id)
      .where('user_id', '=', user_id)
      .executeTakeFirst()
    if (binding && (binding.issuer !== claim.issuer || binding.subject !== claim.subject))
      throw new Problem('UNAUTHENTICATED')
    if (!binding) {
      // Matching e-mail alone never attaches an existing password account.
      // First login is allowed only for a managed account from this directory.
      if (!logged) {
        if (person.directory_owner !== tenant_id) throw new Problem('UNAUTHENTICATED')
        const entry = await tx
          .selectFrom('scim_users')
          .select('id')
          .where('user_id', '=', user_id)
          .where('deleted_at', 'is', null)
          .executeTakeFirst()
        if (!entry) throw new Problem('UNAUTHENTICATED')
      }
      const attached = await tx
        .insertInto('oidc_links')
        .values({ tenant_id, user_id, issuer: claim.issuer, subject: claim.subject })
        .onConflict((c) => c.doNothing())
        .returning('id')
        .executeTakeFirst()
      if (!attached) throw new Problem('CONFLICT')
      await audit(tx, ctx, { target_type: 'oidc_link', target_id: attached.id, action: 'oidc.linked' })
    }
    if (logged) return { linked: true as const, session: logged }
    const session = await createSession(tx, user_id, secret, tenant_id)
    await audit(tx, ctx, {
      target_type: 'membership',
      target_id: ctx.membership_id,
      action: 'oidc.signed_in',
    })
    return { linked: false as const, session }
  })
}

export async function connectionStatus(tx: Tx, ctx: Context, session: SignedIn, issuer?: string) {
  const user = await tx
    .selectFrom('users')
    .select('directory_owner')
    .where('id', '=', ctx.user_id)
    .executeTakeFirstOrThrow()
  const link = await tx
    .selectFrom('oidc_links')
    .select('issuer')
    .where('user_id', '=', ctx.user_id)
    .executeTakeFirst()
  return {
    enabled: !!issuer,
    linked: !!link,
    issuer: link?.issuer ?? issuer ?? null,
    managed: user.directory_owner === ctx.tenant_id,
    scoped: !!session.identity_org,
  }
}

export async function disconnectIdentity(tx: Tx, ctx: Context, session: SignedIn) {
  if (session.identity_org) throw new Problem('FORBIDDEN')
  await ensureLocalSession(tx, session)
  await lockKey(tx, 'oidc-link:' + ctx.tenant_id + ':' + ctx.user_id)
  const link = await tx
    .deleteFrom('oidc_links')
    .where('user_id', '=', ctx.user_id)
    .returning('id')
    .executeTakeFirst()
  if (!link) throw new Problem('NOT_FOUND')
  await tx
    .updateTable('sessions')
    .set({ revoked_at: new Date() })
    .where('user_id', '=', ctx.user_id)
    .where('identity_org', '=', ctx.tenant_id)
    .where('revoked_at', 'is', null)
    .execute()
  await audit(tx, ctx, { target_type: 'oidc_link', target_id: link.id, action: 'oidc.unlinked' })
}
