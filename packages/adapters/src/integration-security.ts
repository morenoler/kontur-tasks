import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { request } from 'node:https'
import type { IncomingHttpHeaders } from 'node:http'
import type { TLSSocket } from 'node:tls'
import { z } from 'zod'
import { invalid, Problem } from '../../domain/src/errors.js'
import type { Config } from './config.js'

import { maxHookBytes } from '../../contracts/src/integrations.js'
import type { Connection, ConnectionCapabilities } from '../../contracts/src/integrations.js'
import type { IntegrationVault } from '../../domain/src/integrations.js'
export const secretsSchema = z.strictObject({
  signing_secret: z.string().min(16).max(4096),
  access_token: z.string().min(1).max(16384).optional(),
  endpoint: z.string().max(2048).optional(),
})
export type ServiceSecrets = z.infer<typeof secretsSchema>
export function masterKey(config: Config) {
  if (config.INTEGRATION_MASTER_KEY) return config.INTEGRATION_MASTER_KEY
  if (config.local) return config.SESSION_SECRET
  throw new Problem('DEPENDENCY_UNAVAILABLE')
}
function vaultKey(master: string) {
  return createHmac('sha256', master).update('kontur:integration-vault:v1').digest()
}
export function sealSecrets(master: string, tenant: string, connection: string, data: ServiceSecrets) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', vaultKey(master), nonce)
  cipher.setAAD(Buffer.from(tenant + ':' + connection))
  const bytes = cipher.update(JSON.stringify(secretsSchema.parse(data)), 'utf8')
  return Buffer.concat([nonce, bytes, cipher.final(), cipher.getAuthTag()]).toString('base64url')
}
export function openSecrets(master: string, tenant: string, connection: string, box: string): ServiceSecrets {
  try {
    const bytes = Buffer.from(box, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', vaultKey(master), bytes.subarray(0, 12))
    decipher.setAAD(Buffer.from(tenant + ':' + connection))
    decipher.setAuthTag(bytes.subarray(-16))
    const plain = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()])
    return secretsSchema.parse(JSON.parse(plain.toString('utf8')))
  } catch {
    throw new Problem('DEPENDENCY_UNAVAILABLE')
  }
}
export function signWebhook(secret: string, raw: Buffer, timestamp: number) {
  return (
    'sha256=' +
    createHmac('sha256', secret)
      .update(String(timestamp) + '.')
      .update(raw)
      .digest('hex')
  )
}
function same(left: string, right: string) {
  const a = Buffer.from(left),
    b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function validateSignature(
  provider: string,
  secret: string,
  body: Buffer,
  headers: IncomingHttpHeaders,
  now = Math.floor(Date.now() / 1000),
) {
  const header = (name: string) => {
    const h = headers[name]
    if (typeof h !== 'string' || !h) throw new Problem('UNAUTHENTICATED')
    return h
  }
  const stamp = (name: string) => {
    const value = header(name)
    if (!/^[1-9][0-9]{8,10}$/.test(value) || Math.abs(now - Number(value)) > 300)
      throw new Problem('UNAUTHENTICATED')
    return value
  }
  let valid: boolean
  switch (provider) {
    case 'GITHUB':
      valid = same(
        header('x-hub-signature-256'),
        'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
      )
      break
    case 'GITLAB':
      if (secret.startsWith('whsec_')) {
        const signed = header('webhook-id') + '.' + stamp('webhook-timestamp') + '.'
        const key = Buffer.from(secret.slice(6), 'base64')
        const signature = 'v1,' + createHmac('sha256', key).update(signed).update(body).digest('base64')
        valid =
          key.length >= 16 &&
          header('webhook-signature')
            .split(' ')
            .some((item) => same(item, signature))
      } else {
        // Legacy secret-token mode. Never fall back for a configured signing key.
        valid = same(header('x-gitlab-token'), secret)
      }
      break
    case 'TEAMS': {
      const key = Buffer.from(secret, 'base64')
      valid =
        key.length >= 16 &&
        same(header('authorization'), 'HMAC ' + createHmac('sha256', key).update(body).digest('base64'))
      break
    }
    case 'SLACK':
      valid = same(
        header('x-slack-signature'),
        'v0=' +
          createHmac('sha256', secret)
            .update('v0:' + stamp('x-slack-request-timestamp') + ':')
            .update(body)
            .digest('hex'),
      )
      break
    default:
      valid = same(header('x-signature'), signWebhook(secret, body, Number(stamp('x-timestamp'))))
  }
  if (!valid) throw new Problem('UNAUTHENTICATED')
}

const nonPublic = new BlockList()
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '168.63.129.16/32',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
]) {
  const [ip, length] = range.split('/')
  nonPublic.addSubnet(ip!, Number(length), ip!.includes(':') ? 'ipv6' : 'ipv4')
}
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
export function publicAddress(ip: string) {
  if (isIP(ip) === 4) return !nonPublic.check(ip, 'ipv4')
  return isIP(ip) === 6 && !ip.includes('%') && globalV6.check(ip, 'ipv6') && !nonPublic.check(ip, 'ipv6')
}
export function checkedEndpoint(value: string, allowed: string) {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    invalid('endpoint', 'INVALID_ENDPOINT')
  }
  const host = url.hostname
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    isIP(host) ||
    !host.includes('.') ||
    !/^[a-z0-9.-]+$/.test(host) ||
    host.endsWith('.') ||
    /(^|\.)(?:localhost|local|internal|localdomain|home|lan|arpa|onion)$/.test(host) ||
    !allowed
      .toLowerCase()
      .split(',')
      .some((entry) => entry.trim() === host)
  )
    invalid('endpoint', 'RECEIVER_DENIED')
  return url
}
type Answer = { address: string; family: number }
type Resolve = (host: string) => Promise<Answer[]>
export async function resolveRecipient(
  url: URL,
  resolve: Resolve = (host) => lookup(host, { all: true, verbatim: true }),
) {
  const candidates = await resolve(url.hostname)
  if (
    !candidates.length ||
    candidates.some((ip) => !publicAddress(ip.address) || isIP(ip.address) !== ip.family)
  )
    invalid('endpoint', 'RECEIVER_DENIED')
  return candidates[0]!
}
export type HookMessage = { url: URL; headers: Record<string, string>; body: Buffer; signal: AbortSignal }
export type HookTransport = (message: HookMessage) => Promise<{ status: number }>
export function createHookTransport(dns?: Resolve, connect: typeof request = request): HookTransport {
  return async ({ url, headers, body, signal }) => {
    if (body.length > maxHookBytes) throw new Problem('PAYLOAD_TOO_LARGE')
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10000)])
    deadline.throwIfAborted()
    const answer = await new Promise<Answer>((resolve, reject) => {
      const cancel = () => reject(deadline.reason)
      deadline.addEventListener('abort', cancel, { once: true })
      resolveRecipient(url, dns)
        .then(resolve, reject)
        .finally(() => deadline.removeEventListener('abort', cancel))
    })
    deadline.throwIfAborted()
    // Pin the vetted address. The original host remains the SNI and certificate name.
    // A new connection is required for every attempt. Redirects are terminal failures.
    return new Promise((resolve, reject) => {
      const req = connect(
        {
          hostname: answer.address,
          port: 443,
          servername: url.hostname,
          method: 'POST',
          agent: false,
          signal: deadline,
          rejectUnauthorized: true,
          path: url.pathname + url.search,
          headers: {
            ...headers,
            host: url.host,
            'content-type': 'application/json; charset=utf-8',
            'content-length': body.length,
          },
        },
        (response) => {
          response.destroy()
          resolve({ status: response.statusCode ?? 502 })
        },
      )
      req.once('error', reject)
      req.once('socket', (socket) => {
        const tls = socket as TLSSocket
        tls.once('secureConnect', () => {
          if (
            !tls.authorized ||
            !tls.remoteAddress ||
            !publicAddress(tls.remoteAddress) ||
            normalIp(tls.remoteAddress) !== normalIp(answer.address)
          ) {
            req.destroy(new Problem('VALIDATION_ERROR'))
            return
          }
          req.end(body)
        })
      })
    })
  }
}

export const sendHook = createHookTransport()
function normalIp(value: string) {
  return isIP(value) === 6 ? new URL('https://[' + value + ']/').hostname : value
}

// Reveal only configuration flags and the IDs from this authorised page.
// Delivery and subscription creation still validate the actual URL and key.
export function connectionCapabilities(config: Config, rows: readonly Connection[]): ConnectionCapabilities {
  const secret_storage = !config.sandbox && !!(config.local || config.INTEGRATION_MASTER_KEY)
  const hosts = new Set<string>()
  if (secret_storage) {
    for (const value of config.INTEGRATION_ALLOWED_HOSTS.split(',')) {
      const host = value.trim().toLowerCase()
      if (!host) continue
      try {
        const candidate = checkedEndpoint('https://' + host, host)
        if (candidate.hostname === host) hosts.add(candidate.origin)
      } catch {
        // Never treat a malformed or non-public entry as an available destination.
      }
    }
  }
  return {
    secret_storage,
    webhook_destinations: hosts.size > 0,
    webhook_connection_ids: rows
      .filter(
        (row) =>
          row.state === 'ACTIVE' && row.scopes.includes('send') && row.endpoint && hosts.has(row.endpoint),
      )
      .map((row) => row.id),
  }
}

export function integrationVault(config: Config): IntegrationVault {
  return {
    endpoint: (value) => checkedEndpoint(value, config.INTEGRATION_ALLOWED_HOSTS),
    seal: (tenant, connection, data) => sealSecrets(masterKey(config), tenant, connection, data),
    open: (tenant, connection, box) => openSecrets(masterKey(config), tenant, connection, box),
  }
}
