import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react'
import { authRequest, readSession, sessionQuery, workspaceKeys } from './api'
import { AppStatus } from './frame'
import { clearDrafts } from './discussion-model'
import { isUnauthenticated, type Session } from './identity'
import { useLocale } from './locale'

interface Identity {
  session: Session | null
  explicitLogout: boolean
  refresh: (notify?: boolean) => Promise<Session | null>
  expire: () => void
  logout: () => Promise<void>
}

const Context = createContext<Identity | null>(null)

export function useIdentity() {
  const identity = useContext(Context)
  if (identity === null) throw new Error('Missing identity provider')
  return identity
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const queries = useQueryClient()
  const { setLocale } = useLocale()
  const channel = useRef<BroadcastChannel | null>(null)
  const [explicitLogout, setExplicitLogout] = useState(false)
  const me = useQuery({
    queryKey: sessionQuery, queryFn: ({ signal }) => readSession(signal),
    refetchOnWindowFocus: 'always', retry: false,
  })
  const session = me.data ?? null
  const clearPrivate = useCallback(() => {
    queries.removeQueries({ queryKey: workspaceKeys })
    queries.getMutationCache().clear()
  }, [queries])
  const expire = useCallback(() => {
    void queries.cancelQueries({ queryKey: sessionQuery })
    queries.setQueryData(sessionQuery, null)
    clearDrafts()
    clearPrivate()
  }, [queries, clearPrivate])

  const refresh = useCallback(async (notify = false) => {
    await queries.cancelQueries({ queryKey: sessionQuery })
    const fresh = await readSession()
    const previous = queries.getQueryData<Session | null>(sessionQuery)
    if (fresh?.user.id !== previous?.user.id) clearDrafts()
    if (fresh?.user.id !== previous?.user.id || fresh?.csrf_token !== previous?.csrf_token) clearPrivate()
    if (fresh) setExplicitLogout(false)
    queries.setQueryData(sessionQuery, fresh)
    if (notify) channel.current?.postMessage('changed')
    return fresh
  }, [queries, clearPrivate])

  const logout = useCallback(async () => {
    if (!session) return
    setExplicitLogout(true)
    try {
      await authRequest('logout', { method: 'POST', csrfToken: session.csrf_token })
    } catch (error) {
      if (!isUnauthenticated(error)) {
        setExplicitLogout(false)
        throw error
      }
    }
    expire()
    channel.current?.postMessage('expired')
  }, [session, expire])

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const bus = new BroadcastChannel('kontur.session')
    channel.current = bus
    bus.onmessage = ({ data }) => {
      if (data === 'expired') { setExplicitLogout(true); expire() }
      if (data === 'changed') {
        setExplicitLogout(false)
        clearPrivate()
        void queries.invalidateQueries({ queryKey: sessionQuery })
      }
    }
    return () => {
      channel.current = null
      bus.close()
    }
  }, [expire, queries, clearPrivate])

  useEffect(() => {
    if (session?.user.locale) setLocale(session.user.locale)
  }, [session?.user.id, session?.user.locale, setLocale])
  useEffect(() => {
    // On the first render /me has not answered yet. Preserve a same-tab draft through reload.
    if (me.isSuccess && !session) { clearDrafts(); clearPrivate() }
  }, [me.isSuccess, session, clearPrivate])

  const value = useMemo(() => ({ session, explicitLogout, refresh, expire, logout }),
    [session, explicitLogout, refresh, expire, logout])
  if (me.isPending) return <AppStatus />
  if (me.isError && me.data === undefined) return <AppStatus retry={() => void me.refetch()} />
  return <Context.Provider value={value}>{children}</Context.Provider>
}
