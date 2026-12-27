import { argon2, randomBytes, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const derive = promisify(argon2)
const profile = { memory: 19 * 1024, passes: 2, parallelism: 1, tagLength: 32 } as const
const prefix = `$argon2id$v=19$m=${profile.memory},t=${profile.passes},p=${profile.parallelism}$`
const dummy = { nonce: randomBytes(16), tag: randomBytes(profile.tagLength) }

export function validPassword(password: string): boolean {
  // Reject isolated UTF-16 surrogates which would collapse into the same replacement character in UTF-8.
  if (typeof password !== 'string' || password.length > 256 || /[\uD800-\uDFFF]/u.test(password)) return false
  const length = Array.from(password).length
  return length >= 12 && length <= 128
}

function encode(bytes: Buffer) {
  return bytes.toString('base64').replace(/=+$/, '')
}

function parseHash(value: string) {
  // Only accept known profiles. Never pass memory or runtime parameters from stored data to a worker.
  if (typeof value !== 'string' || value.length !== prefix.length + 66 || !value.startsWith(prefix)) return
  const [salt, digest] = value.slice(prefix.length).split('$')
  if (salt?.length !== 22 || digest?.length !== 43) return
  const nonce = Buffer.from(salt, 'base64')
  const tag = Buffer.from(digest, 'base64')
  if (encode(nonce) === salt && encode(tag) === digest) return { nonce, tag }
}

export async function hashPassword(password: string): Promise<string> {
  if (!validPassword(password)) throw new RangeError('Expected 12 to 128 Unicode characters')
  const nonce = randomBytes(16)
  const tag = await derive('argon2id', { ...profile, message: password, nonce })
  return `${prefix}${encode(nonce)}$${encode(tag)}`
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  // Perform one native derivation on missing users and malformed entries too.
  const stored = parseHash(encoded)
  const valid = validPassword(password)
  const { nonce, tag } = stored ?? dummy
  const derived = await derive('argon2id', { ...profile, message: valid ? password : dummy.tag, nonce })
  return timingSafeEqual(tag, derived) && Boolean(stored) && valid
}
