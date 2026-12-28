import type { ApiFieldError } from '../../../packages/contracts/src/client.js'

export type { Profile as Account, Tenant, Me as Session } from '../../../packages/contracts/src/types.js'

export interface AuthOptions {
  demo_enabled: boolean
  oidc_enabled?: boolean
}

export interface Failure {
  code?: string
  status?: number
  errors?: ApiFieldError[]
  trace_id?: string
}

export const failure = (raw: unknown): Failure =>
  typeof raw === 'object' && raw !== null ? raw as Failure : {}

export function isUnauthenticated(error: unknown): boolean {
  const { status, code } = failure(error)
  return status === 401 || code === 'UNAUTHENTICATED'
}

// A failed background refresh must not replace an open editor with a
// loading/error page. Denied and missing resources must drop cached content.
export function canKeepDraft(error:unknown) {
  const status=failure(error).status
  return !status || status===408 || status===429 || status>=500
}
export function hideCachedData(query:{isError:boolean;error:unknown;data:unknown}) {
  return query.isError && (!query.data || !canKeepDraft(query.error))
}

export function tenantUrl(slug: string, suffix = '/home'): string {
  return `/t/${encodeURIComponent(slug)}${suffix}`
}

export function safeReturn(raw: unknown) {
  if (typeof raw === 'string' && /^\/forms\/[a-f0-9-]{36}\/[a-f0-9-]{36}$/i.test(raw)) return raw
  if (typeof raw !== 'string' || !/^\/t\/[\w-]+\//.test(raw)) return undefined
  try {
    const target = new URL(raw, 'https://local.invalid')
    if (target.origin !== 'https://local.invalid' || !target.pathname.startsWith('/t/')) return undefined
    return target.pathname + target.search
  } catch {
    return undefined
  }
}

export function readTicket(search: string, hash: string): string {
  const queryTicket = new URLSearchParams(search).get('token')
  const fragment = new URLSearchParams(hash.replace(/^#/, '')).get('token')
  return (fragment ?? queryTicket ?? '').trim()
}

export const allowedPassword = (text: string): boolean => {
  const length = Array.from(text).length
  return length >= 12 && length <= 128
}
