import { randomUUID, createHash } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { smoke } from '../../packages/db/src/seed.js'

// Only the disposable Playwright host wires this transport into its API.
// No testing flow or private key is shipped with the normal server.
export async function testProvider() {
  const issuer = 'https://identity.example.test'
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwk = await exportJWK(publicKey)
  const provider = {
    issuer,
    client_id: 'tasks',
    client_secret: randomUUID(),
    authorization_endpoint: issuer + '/authorize',
    token_endpoint: issuer + '/token',
    jwks_uri: issuer + '/keys',
  }
  const realm = { tenant_id: smoke.north, domains: ['north.test'], provider }
  async function send(input: string, init: RequestInit) {
    if (input === provider.jwks_uri)
      return Response.json({ keys: [{ ...jwk, kid: 'staff', use: 'sig', alg: 'RS256' }] })
    if (input !== provider.token_endpoint) throw new Error('Unrecognised destination')
    const data = new URLSearchParams(String(init.body))
    const [nonce, challenge] = String(data.get('code')).split('.')
    const expected = createHash('sha256')
      .update(data.get('code_verifier') ?? '')
      .digest('base64url')
    if (!nonce || challenge !== expected) return Response.json({ error: 'invalid_grant' }, { status: 400 })
    const id_token = await new SignJWT({
      email: 'owner@north.test',
      sub: 'test-owner',
      iss: issuer,
      aud: provider.client_id,
      nonce,
      email_verified: true,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'staff' })
      .setIssuedAt()
      .setExpirationTime('60s')
      .sign(privateKey)
    return Response.json({ access_token: 'unused', token_type: 'Bearer', id_token })
  }
  return { settings: JSON.stringify([realm]), send }
}
