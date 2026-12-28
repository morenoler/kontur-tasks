import * as oidc from 'openid-client'
import { z } from 'zod'
import type { Config } from './config.js'
import { Problem } from '../../domain/src/errors.js'

const https = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine((raw) => {
    const u = new URL(raw)
    return !u.username && !u.password && !u.search && !u.hash
  })
const realm = z.strictObject({
  tenant_id: z.uuid(),
  domains: z.array(z.hostname().toLowerCase()).min(1).max(64),
  provider: z
    .strictObject({
      issuer: https,
      authorization_endpoint: https,
      token_endpoint: https,
      jwks_uri: https,
      client_id: z.string().min(1).max(512),
      client_secret: z.string().min(1).max(4096),
      signing_algorithm: z.enum(['RS256', 'ES256', 'PS256']).default('RS256'),
      client_auth: z.enum(['basic', 'post']).default('basic'),
    })
    .optional(),
})
export type Realm = z.infer<typeof realm>
export type Provider = NonNullable<Realm['provider']>
export function identityRealms(raw: string | undefined) {
  if (!raw?.trim()) return []
  try {
    const result = z.array(realm).max(128).parse(JSON.parse(raw))
    const ids = new Set(result.map((item) => item.tenant_id))
    if (ids.size !== result.length) throw new Error()
    return result
  } catch {
    // Never expose an invalid client secret in a configuration error.
    throw new Error('Invalid settings: IDENTITY_REALMS')
  }
}
export function lookupRealm(config: Config, tenant: string) {
  const row = identityRealms(config.IDENTITY_REALMS).find((r) => r.tenant_id === tenant)
  if (!row) throw new Problem('NOT_FOUND')
  return row
}
export function managedEmail(realm: Realm, raw: string) {
  const value = raw.trim().toLowerCase()
  if (!z.email().max(320).safeParse(value).success || !realm.domains.includes(value.split('@')[1]!))
    throw new Problem('FORBIDDEN')
  return value
}
type Transport = (url: string, init: RequestInit) => Promise<Response>

// Operators supply the endpoints explicitly. Neither the browser nor an IdP
// discovery document can steer a credential-bearing request to a new host.
export function oidcClient(provider: Provider, webOrigin: string, send: Transport = fetch) {
  const {
    issuer,
    authorization_endpoint,
    token_endpoint,
    jwks_uri,
    client_id,
    client_secret,
    client_auth,
    signing_algorithm,
  } = provider
  const configuration = new oidc.Configuration(
    { issuer, authorization_endpoint, token_endpoint, jwks_uri },
    client_id,
    { client_secret, id_token_signed_response_alg: signing_algorithm },
    client_auth === 'post' ? oidc.ClientSecretPost(client_secret) : oidc.ClientSecretBasic(client_secret),
  )
  configuration.timeout = 10
  configuration[oidc.customFetch] = async (input, options) => {
    if (![new URL(token_endpoint).href, new URL(jwks_uri).href].includes(new URL(input).href))
      throw new Problem('DEPENDENCY_UNAVAILABLE')
    const body = options.body instanceof Uint8Array ? new Uint8Array(options.body) : options.body
    return send(input, { ...options, body, redirect: 'error' })
  }
  oidc.enableNonRepudiationChecks(configuration)
  const redirect_uri = new URL('/auth/oidc/callback', webOrigin).href
  return {
    async start(state: string, nonce: string, verifier: string) {
      const code_challenge = await oidc.calculatePKCECodeChallenge(verifier)
      return oidc.buildAuthorizationUrl(configuration, {
        redirect_uri,
        scope: 'openid email profile',
        response_type: 'code',
        state,
        nonce,
        code_challenge,
        code_challenge_method: 'S256',
      }).href
    },
    async verify(response: { code: string; state: string; iss?: string }, nonce: string, verifier: string) {
      const target = new URL(redirect_uri)
      target.searchParams.set('state', response.state)
      target.searchParams.set('code', response.code)
      if (response.iss) target.searchParams.set('iss', response.iss)
      try {
        const token = await oidc.authorizationCodeGrant(configuration, target, {
          expectedState: response.state,
          expectedNonce: nonce,
          pkceCodeVerifier: verifier,
          idTokenExpected: true,
        })
        const claims = token.claims()
        if (
          !claims ||
          claims.iss !== issuer ||
          !claims.sub ||
          claims.sub.length > 255 ||
          claims.email_verified !== true ||
          typeof claims.email !== 'string'
        )
          throw new Error()
        return { issuer, subject: claims.sub, email: claims.email }
      } catch {
        throw new Problem('UNAUTHENTICATED')
      }
    },
  }
}
export type OidcClient = ReturnType<typeof oidcClient>
