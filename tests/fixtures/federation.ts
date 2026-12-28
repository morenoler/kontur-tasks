import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { apiFixture, smoke, type Browser } from './api.js'
import type { DirectoryGrant, DirectoryKey } from '../../packages/contracts/src/federation.js'

export const issuer = 'https://identity.example.test'
export const org = '/api/v1/tenants/' + smoke.north
const path = '/api/v1/auth/oidc/'
const post = (body: unknown) => ({ method: 'POST' as const, body })

export async function identityFixture(t: TestContext) {
  const kit = await apiFixture(t)
  const key = randomUUID()
  const provider = {
    issuer,
    client_id: 'tasks',
    client_secret: key,
    authorization_endpoint: issuer + '/authorize',
    token_endpoint: issuer + '/token',
    jwks_uri: issuer + '/keys',
  }
  const realm = { tenant_id: smoke.north, domains: ['north.test'], provider }
  kit.config.IDENTITY_REALMS = JSON.stringify([realm])
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwk = await exportJWK(publicKey)
  const codes = new Map<string, Record<string, unknown>>()
  let exchanges = 0
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url === provider.jwks_uri)
      return Response.json({ keys: [{ ...jwk, kid: 'staff', use: 'sig', alg: 'RS256' }] })
    if (url !== provider.token_endpoint) throw new Error('Unrecognised destination')
    exchanges++
    const code = new URLSearchParams(String(options.body)).get('code')!
    const grant = codes.get(code)
    if (!grant) return Response.json({ error: 'invalid_grant' }, { status: 400 })
    const id_token = await new SignJWT(grant)
      .setProtectedHeader({ alg: 'RS256', kid: 'staff' })
      .setIssuedAt()
      .setExpirationTime('60s')
      .sign(privateKey)
    return Response.json({ access_token: 'unused', token_type: 'Bearer', id_token })
  })
  async function start(
    client: Browser,
    email: string,
    mode: 'link' | 'login' = 'login',
    sub = 'staff:' + email,
  ) {
    const res = await client.send(path + 'start', post({ slug: 'north', mode }))
    assert.equal(res.statusCode, 200)
    const cookie = res.cookies.find((c) => c.name === 'kontur_oidc')
    assert.ok(cookie?.httpOnly && cookie.sameSite === 'Lax' && cookie.maxAge === 300)
    const url = new URL(res.json().url)
    assert.equal(url.origin, issuer)
    const code = randomUUID()
    const state = url.searchParams.get('state')
    codes.set(code, {
      email,
      sub,
      iss: issuer,
      aud: provider.client_id,
      nonce: url.searchParams.get('nonce'),
      email_verified: true,
    })
    const binding = cookie.name + '=' + cookie.value
    async function complete(next = client, proof = binding) {
      const answer = await next.send(path + 'complete', {
        ...post({ code, iss: issuer, state }),
        headers: { cookie: [next.cookie, proof].filter(Boolean).join('; ') },
      })
      const session = answer.cookies.find((c) => c.name === 'kontur_session')
      if (session) next.cookie = session.name + '=' + session.value
      return answer
    }
    return { complete, binding, code, state }
  }
  async function grant(
    client: Browser,
    scopes: DirectoryGrant['scopes'] = ['users.read', 'users.write', 'groups.read', 'groups.write'],
  ) {
    const issued = await client.send(
      '/directory/tokens',
      post({ name: 'Test directory', scopes, expires_in_days: 7 }),
    )
    assert.equal(issued.statusCode, 201)
    const result = issued.json<DirectoryKey>()
    assert.ok(result.token)
    return { ...result, token: result.token }
  }
  return { ...kit, start, grant, count: () => exchanges, realm, key, codes }
}
