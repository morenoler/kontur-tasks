import { client, type RequestOptions } from '../../../packages/contracts/src/client.js'
import { invoke } from '../../../packages/contracts/src/typed-client.js'
import { isUnauthenticated, type Session, type Tenant } from './identity.js'

export type { Page, RequestOptions } from '../../../packages/contracts/src/client.js'

export const authPath = '/api/v1/auth/'
export const sessionQuery = ['me'] as const
export const workspaceKeys = ['workspace'] as const

export async function readSession(signal?: AbortSignal): Promise<Session | null> {
  try {
    return await invoke('auth.me', { signal })
  } catch (error) {
    if (isUnauthenticated(error)) return null
    throw error
  }
}

export function authRequest<T>(action: string, options: RequestOptions): Promise<T> {
  return client.request<T>(authPath + action, options)
}

export function workspacePath(tenant: Pick<Tenant, 'id'>, path: string): string {
  return `/api/v1/tenants/${encodeURIComponent(tenant.id)}${path}`
}

export function sessionApi(
  session: Session,
  tenant: Tenant,
  locale: string,
  expired: () => void,
) {
  async function send<T>(path: string, options: RequestOptions = {}) {
    try {
      return await client.request<T>(path, {
        ...options,
        headers: { 'Accept-Language': locale, ...options.headers },
        csrfToken: session.csrf_token,
      })
    } catch (error) {
      if (isUnauthenticated(error)) expired()
      throw error
    }
  }

  return {
    request: <T,>(path: string, options?: RequestOptions) => send<T>(workspacePath(tenant, path), options),
    updateProfile: (body: object) => send<Session>('/api/v1/me', {
      method: 'PATCH', body, version: session.user.version,
    }),
  }
}
