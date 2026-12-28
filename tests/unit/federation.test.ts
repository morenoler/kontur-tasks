import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import {
  identityRealms,
  managedEmail,
  oidcClient,
  type Provider,
} from '../../packages/adapters/src/federation.js'

const issuer = 'https://id.example.test'
const provider: Provider = {
  issuer,
  authorization_endpoint: issuer + '/authorize',
  token_endpoint: issuer + '/token',
  jwks_uri: issuer + '/keys',
  client_id: 'tasks',
  client_secret: randomUUID(),
  client_auth: 'basic',
  signing_algorithm: 'RS256',
}
test('X3-02: duplicate realms, unapproved domains and non-HTTPS endpoints fail without disclosing configuration', () => {
  const raw = { tenant_id: randomUUID(), domains: ['NORTH.TEST'], provider }
  assert.deepEqual(identityRealms(undefined), [])
  const first = identityRealms(JSON.stringify([raw]))[0]!
  assert.equal(managedEmail(first, ' Anna@North.test '), 'anna@north.test')
  assert.throws(() => managedEmail(first, 'anna@bad.north.test'), /FORBIDDEN/)
  assert.throws(() => managedEmail(first, 'bad-address'), /FORBIDDEN/)
  for (const input of [
    [raw, raw],
    [{ ...raw, provider: { ...provider, jwks_uri: 'http://id.example.test/keys' } }],
    {},
  ]) {
    assert.throws(
      () => identityRealms(JSON.stringify(input)),
      (e: Error) => e.message === 'Invalid settings: IDENTITY_REALMS',
    )
  }
})
test('X3-02: authorization code and S256 challenge use a bound nonce, signed ID token, exact issuer, verified e-mail and client audience', async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwk = await exportJWK(publicKey)
  const origin = 'https://tasks.example.test'
  const state = randomUUID(),
    nonce = randomUUID(),
    verifier = randomBytes(48).toString('base64url')
  const user = 'anna@north.test',
    sub = randomUUID()
  let claims: Record<string, unknown> = {}
  let visited = 0
  const client = oidcClient(provider, origin, async (url, init) => {
    assert.equal(init.redirect, 'error')
    if (url === provider.jwks_uri)
      return Response.json({ keys: [{ ...jwk, alg: 'RS256', use: 'sig', kid: 'k1' }] })
    assert.equal(url, provider.token_endpoint)
    assert.ok(new Headers(init.headers).get('authorization')?.startsWith('Basic '))
    const params = new URLSearchParams(String(init.body))
    assert.equal(params.get('code_verifier'), verifier)
    assert.equal(params.get('redirect_uri'), origin + '/auth/oidc/callback')
    assert.equal(params.get('code'), 'test-code')
    const id_token = await new SignJWT({
      nonce,
      email: user,
      email_verified: true,
      sub,
      aud: 'tasks',
      iss: issuer,
      ...claims,
    })
      .setIssuedAt()
      .setExpirationTime('60s')
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .sign(privateKey)
    visited++
    return Response.json({ access_token: 'unused', token_type: 'Bearer', id_token })
  })
  const start = new URL(await client.start(state, nonce, verifier))
  assert.equal(start.pathname, '/authorize')
  assert.equal(start.searchParams.get('code_challenge_method'), 'S256')
  assert.ok(start.searchParams.get('code_challenge'))
  assert.equal(start.searchParams.get('state'), state)
  assert.ok(!start.href.includes(provider.client_secret))
  assert.ok(!start.href.includes(verifier))
  const check = () => client.verify({ state, code: 'test-code', iss: issuer }, nonce, verifier)
  assert.deepEqual(await check(), { issuer, subject: sub, email: user })
  for (claims of [
    { nonce: 'other' },
    { iss: 'https://elsewhere.test' },
    { aud: 'other' },
    { email_verified: false },
    { email: null },
  ]) {
    await assert.rejects(check(), /UNAUTHENTICATED/)
  }
  assert.equal(visited, 6)
})
