import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CheckCircle2, X } from 'lucide-react'
import { sessionApi, workspaceKeys, type Page, type RequestOptions } from './api'
import { clearDrafts } from './discussion-model'
import { failure, tenantUrl, type Session, type Tenant } from './identity'
import { common, useLocale, useText } from './locale'
import { useIdentity } from './session'

interface Site {
  session: Session
  tenant: Tenant
  key: readonly string[]
  api: ReturnType<typeof sessionApi>
  path: (suffix: string) => string
  notify: (message: string) => void
}

const SiteContext = createContext<Site | null>(null)

export function WorkProvider({ session, tenant, children }: { session: Session; tenant: Tenant; children: ReactNode }) {
  const { expire } = useIdentity()
  const t = useText(common)
  const { locale } = useLocale()
  const api = useMemo(() => sessionApi(session, tenant, locale, expire), [session, tenant, locale, expire])
  const [notice, setNotice] = useState<{ message: string } | null>(null)
  const notify = useCallback((message: string) => setNotice({ message }), [])
  useEffect(() => {
    if (!notice) return
    const handle = window.setTimeout(() => setNotice(null), 4200)
    return () => window.clearTimeout(handle)
  }, [notice])
  const value = useMemo<Site>(() => ({
    session, tenant, api, notify,
    key: [...workspaceKeys, session.user.id, tenant.id, String(tenant.access_revision)],
    path: (suffix: string) => tenantUrl(tenant.slug, suffix),
  }), [session, tenant, api, notify])
  return <SiteContext.Provider value={value}>
    {children}
    <div className="toast-slot" role="status" aria-live="polite">
      {notice && <div className="toast">
        <CheckCircle2 size={19} aria-hidden />
        <span>{notice.message}</span>
        <button type="button" className="icon-button" onClick={() => setNotice(null)} aria-label={t('close')}>
          <X size={16} aria-hidden />
        </button>
      </div>}
    </div>
  </SiteContext.Provider>
}

export function useSite() {
  const site = useContext(SiteContext)
  if (site === null) throw new Error('Missing workspace context')
  return site
}

export function useDebounced<T>(value: T, delay = 250) {
  const [result, setResult] = useState(value)
  useEffect(() => {
    const handle = window.setTimeout(() => setResult(value), delay)
    return () => window.clearTimeout(handle)
  }, [value, delay])
  return result
}

export function usePages<T, Meta extends object = object>(path: string, enabled = true, interval?: (items: T[]) => number | false) {
  const { key, api } = useSite()
  const list = useInfiniteQuery({
    queryKey: [...key, path],
    // Do not retain customer names or excerpts when leaving a protected view.
    ...((path.startsWith('/portal/') || path.startsWith('/ai/') || path.startsWith('/portfolio/') || path.includes('/feedback/') || path.startsWith('/ideas/') && path.endsWith('/signals')) && {gcTime: 0}),
    queryFn: ({ pageParam, signal }) => {
      const cursor = pageParam ? (path.includes('?') ? '&' : '?') + 'cursor=' + encodeURIComponent(pageParam) : ''
      return api.request<Page<T> & Meta>(path + cursor, { signal })
    },
    enabled,
    refetchInterval: interval ? query => interval(query.state.data?.pages.flatMap(page => page.data) ?? []) : false,
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.has_more ? last.next_cursor : null,
  })
  const items = useMemo(() => list.data?.pages.flatMap((page) => page.data) ?? [], [list.data])
  return { ...list, items }
}

interface Command {
  path: string
  options: RequestOptions & { method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' }
}

export function useCommand<T = unknown>(success: (response: T) => void | Promise<void>) {
  const { api } = useSite()
  const pending = useRef<{ signature: string; id: string } | null>(null)
  return useMutation({
    mutationFn: async ({ path, options }: Command) => {
      // Preserve the request key if the response was lost, never across changed commands.
      const signature = JSON.stringify([path, options.method, options.version, options.body])
      if (pending.current?.signature !== signature) pending.current = { signature, id: crypto.randomUUID() }
      try {
        const response = await api.request<T>(path, { ...options, idempotencyKey: pending.current.id })
        pending.current = null
        return response
      } catch (reason) {
        const { status, code } = failure(reason)
        if (status && status < 500 && code !== 'IN_PROGRESS') pending.current = null
        throw reason
      }
    },
    onSuccess: success,
    gcTime: 0,
  })
}

// Local ACL changes must publish the new revision before opening the next view.
// Otherwise their delayed SSE signal can close a newly opened, unrelated form.
export function useRefreshAccess() {
  const { key, tenant } = useSite()
  const { refresh, expire } = useIdentity()
  const cache = useQueryClient()
  return async (myRoleChanged = false) => {
    if (myRoleChanged) clearDrafts(tenant.id)
    try {
      const current = await refresh(myRoleChanged)
      const revision = current?.tenants.find(({ id }) => tenant.id === id)?.access_revision
      if (revision !== tenant.access_revision) cache.removeQueries({ queryKey: key })
      else await cache.invalidateQueries({ queryKey: key })
    } catch {
      // A completed role change must never leave the old permissions on screen.
      if (myRoleChanged) expire()
      else await cache.invalidateQueries({ queryKey: key })
    }
  }
}

export function useInvalidate() {
  const { key } = useSite()
  const cache = useQueryClient()
  return useCallback((...prefixes: string[]) => cache.invalidateQueries({
    queryKey: key,
    predicate: (query) => {
      const route = query.queryKey[key.length]
      return !prefixes.length || (typeof route === 'string' && prefixes.some((part) => route.startsWith(part)))
    },
  }), [cache, key])
}
