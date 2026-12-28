import type { Routes, HttpContext } from './http.js'
import { requireSession } from './http.js'
import {
  identityRealms,
  lookupRealm,
  managedEmail,
  oidcClient,
} from '../../../packages/adapters/src/federation.js'
import type {
  SignInAttempt,
  SignInResponse,
  DirectoryGrant,
} from '../../../packages/contracts/src/federation.js'
import {
  beginSignIn,
  completeSignIn,
  connectionStatus,
  disconnectIdentity,
} from '../../../packages/domain/src/federation.js'
import {
  directoryInfo,
  grantDirectory,
  revokeDirectory,
} from '../../../packages/domain/src/directory-tokens.js'
import { identity, sessionCookie } from '../../../packages/domain/src/session.js'
import { Problem } from '../../../packages/domain/src/errors.js'

export const browserCookie = 'kontur_oidc'
export function registerFederation(routes: Routes) {
  const { db, config } = routes.services
  identityRealms(config.IDENTITY_REALMS)
  const cookie = {
    httpOnly: true,
    sameSite: 'lax',
    secure: !config.local,
    path: '/api/v1/auth/oidc',
  } as const
  const realmFor = (tenant_id: string) =>
    identityRealms(config.IDENTITY_REALMS).find((r) => r.tenant_id === tenant_id)
  function attempt(ctx: HttpContext, tenant_id: string) {
    const realm = lookupRealm(config, tenant_id)
    if (!realm.provider) throw new Problem('NOT_FOUND')
    const { issuer, client_id } = realm.provider
    const client = oidcClient(realm.provider, config.WEB_ORIGIN, routes.services.oidcFetch)
    return {
      db,
      tenant_id,
      logged: ctx.session,
      secret: config.SESSION_SECRET,
      trace_id: ctx.req.id,
      client: {
        issuer,
        client_id,
        start: client.start,
        async verify(response: SignInResponse, nonce: string, verifier: string) {
          const claims = await client.verify(response, nonce, verifier)
          return { ...claims, email: managedEmail(realm, claims.email) }
        },
      },
    }
  }
  routes.identity('oidc.start', async (ctx) => {
    const { slug, mode } = ctx.body as SignInAttempt
    const org = await db
      .selectFrom('tenants')
      .select('id')
      .where('slug', '=', slug)
      .where('state', '=', 'ACTIVE')
      .executeTakeFirst()
    if (!org) throw new Problem('NOT_FOUND')
    const { url, browser } = await beginSignIn(attempt(ctx, org.id), mode)
    ctx.reply.setCookie(browserCookie, browser, { ...cookie, maxAge: 300 })
    return { url }
  })
  routes.identity('oidc.complete', async (ctx) => {
    const body = ctx.body as SignInResponse
    const tenant_id = body.state.slice(0, 36)
    const value = ctx.req.cookies[browserCookie]
    if (!value) throw new Problem('UNAUTHENTICATED')
    ctx.reply.clearCookie(browserCookie, cookie)
    const result = await completeSignIn(attempt(ctx, tenant_id), value, body)
    const profile = await identity(db, result.session)
    if (!result.linked)
      ctx.reply.setCookie(sessionCookie, result.session.token, {
        ...cookie,
        path: '/',
        expires: result.session.expires_at,
      })
    return profile
  })
  routes.tenant('oidc.status', (ctx) =>
    connectionStatus(ctx.tx, ctx.actor, requireSession(ctx), realmFor(ctx.actor.tenant_id)?.provider?.issuer),
  )
  routes.tenant('oidc.unlink', (ctx) => disconnectIdentity(ctx.tx, ctx.actor, requireSession(ctx)))
  routes.tenant('directory.list', async ({ tx, actor }) => {
    const realm = realmFor(actor.tenant_id)
    return {
      ...(await directoryInfo(tx, actor)),
      configured: !!realm,
      domains: realm?.domains ?? [],
      base_url: realm ? config.WEB_ORIGIN + '/api/v1/tenants/' + actor.tenant_id + '/scim/v2' : null,
    }
  })
  routes.tenant('directory.create', async ({ tx, actor, body }) => {
    lookupRealm(config, actor.tenant_id)
    return grantDirectory(tx, actor, body as DirectoryGrant)
  })
  routes.tenant('directory.revoke', ({ tx, actor, params, version }) =>
    revokeDirectory(tx, actor, params.id!, version!),
  )
}
