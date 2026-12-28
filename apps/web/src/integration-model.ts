import { Temporal } from '@js-temporal/polyfill'
import type { Token } from '../../../packages/contracts/src/integrations.js'

/** The chosen local date is inclusive. Use the next midnight in the user's zone. */
export function expiry(day: string, timezone: string) {
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined
    const end = Temporal.PlainDate.from(day).add({ days: 1 }).toZonedDateTime(timezone)
    return new Date(end.epochMilliseconds).toISOString()
  } catch {
    return undefined
  }
}
export function tokenStatus(token: Pick<Token, 'revoked_at' | 'expires_at'>, time = Date.now()) {
  return token.revoked_at ? 'revoked' : Date.parse(token.expires_at) <= time ? 'expired' : 'active'
}
export function toggle<T>(values: T[], value: T, enabled: boolean) {
  return enabled ? [...new Set([...values, value])] : values.filter((v) => v !== value)
}
/** Preliminary form feedback only. Authoritative host and DNS policy is evaluated on the server. */
export function secureReceiver(input: string) {
  try {
    const url = new URL(input)
    return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password && !url.hash
  } catch {
    return false
  }
}
