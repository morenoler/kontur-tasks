import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { Problem } from './errors.js'

export type CursorScope = {
  tenant_id: string
  user_id: string
  access_revision: string
  query: unknown
}

const version = 'v1'
const lifetime = 15 * 60 * 1000
const nonceBytes = 12
const tagBytes = 16

// JSON object keys are unordered. Array order and the distinction between absent and null matter.
export function canonicalJson(value: unknown): string {
  const serialized = JSON.stringify(value, (_key, item: unknown) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    }
    if (typeof item === 'number' && !Number.isFinite(item)) throw new TypeError('Invalid JSON number')
    return item
  })
  if (serialized === undefined) throw new TypeError('Expected JSON data')
  return serialized
}

function cursorKey(secret: string) {
  if (!secret) throw new Error('Missing cursor secret')
  return createHmac('sha256', secret)
    .update('kontur:cursor:' + version)
    .digest()
}

export function encodeCursor(secret: string, scope: CursorScope, position: unknown): string {
  if (position === undefined) throw new TypeError('Missing cursor position')
  const nonce = randomBytes(nonceBytes)
  const cipher = createCipheriv('aes-256-gcm', cursorKey(secret), nonce, { authTagLength: tagBytes })
  cipher.setAAD(Buffer.from(canonicalJson(scope)))
  const data = canonicalJson({ position, expires_at: Date.now() + lifetime })
  const encrypted = Buffer.concat([nonce, cipher.update(data, 'utf8'), cipher.final(), cipher.getAuthTag()])
  return version + '.' + encrypted.toString('base64url')
}

export function decodeCursor<T = unknown>(secret: string, scope: CursorScope, cursor: string): T {
  try {
    const [format, encoded, ...extra] = cursor.split('.')
    if (format !== version || !encoded || extra.length) throw new Error()
    const bytes = Buffer.from(encoded, 'base64url')
    if (bytes.length <= nonceBytes + tagBytes || bytes.toString('base64url') !== encoded) throw new Error()
    const nonce = bytes.subarray(0, nonceBytes)
    const decipher = createDecipheriv('aes-256-gcm', cursorKey(secret), nonce, { authTagLength: tagBytes })
    decipher.setAAD(Buffer.from(canonicalJson(scope)))
    decipher.setAuthTag(bytes.subarray(-tagBytes))
    const json = Buffer.concat([decipher.update(bytes.subarray(nonceBytes, -tagBytes)), decipher.final()])
    const data = JSON.parse(json.toString('utf8'))
    if (
      !Number.isSafeInteger(data.expires_at) ||
      Date.now() >= data.expires_at ||
      !Object.hasOwn(data, 'position')
    ) {
      throw new Error()
    }
    return data.position as T
  } catch {
    // All invalid cursor causes share the same response, including changed permissions.
    throw new Problem('CURSOR_INVALID')
  }
}

export function pageSize(input: number | string = 50): number {
  const size = typeof input === 'string' && /^\d+$/.test(input) ? Number(input) : input
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > 100) {
    throw new Problem('VALIDATION_ERROR', [{ field: 'limit', code: 'OUT_OF_RANGE' }])
  }
  return size
}

/** Pass an authorized, stably sorted query result with one lookahead row. */
export function pageResult<T>(rows: readonly T[], limit: number, cursorFor: (last: T) => string) {
  const data = rows.slice(0, pageSize(limit))
  const has_more = rows.length > data.length
  return { data, next_cursor: has_more ? cursorFor(data[data.length - 1]!) : null, has_more }
}
