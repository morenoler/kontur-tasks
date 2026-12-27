import { useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useEffectEvent, useState, type ReactNode } from 'react'
import { sessionQuery, workspacePath } from './api'
import { affectedResources, readSignal, signalNames } from './change-signals'
import { clearDrafts } from './discussion-model'
import type { Session } from './identity'
import { useIdentity } from './session'
import { useInvalidate, useSite } from './work-context'

export function LiveSync({ children }: { children: ReactNode }) {
  const { tenant, session, key } = useSite()
  const { refresh } = useIdentity()
  const cache = useQueryClient()
  const invalidate = useInvalidate()
  const [generation, setGeneration] = useState(0)
  const replaceAccess = useEffectEvent((version?: number) => {
    const current = cache.getQueryData<Session>(sessionQuery)?.tenants.find(({ id }) => id === tenant.id)
    // A project or membership command can refresh /me before its SSE notification arrives.
    if (version && current && current.access_revision >= version) return
    clearDrafts(tenant.id)
    cache.removeQueries({ queryKey: key })
    setGeneration((old) => old + 1)
    void refresh().catch(() => undefined)
  })
  const sync = useEffectEvent((paths: string[]) => {
    if (!paths.length) void cache.invalidateQueries({ queryKey: sessionQuery })
    void invalidate(...paths)
  })

  useEffect(() => {
    const url = workspacePath({ id: tenant.id }, '/events')
    const bus = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('kontur.access') : null
    const affected = new Set<string>()
    let live = false
    let closed = false
    let full = false
    let lastAccess = 0
    let reconnect: number | undefined
    let batch: number | undefined
    let stream: EventSource | undefined

    function access(version?: number) {
      if (!version && Date.now() - lastAccess < 350) return
      if (!version) lastAccess = Date.now()
      replaceAccess(version)
    }
    if (bus) bus.onmessage = ({ data }) => { if (data?.tenant === tenant.id) access(data.version) }

    function receive(event: MessageEvent<string>) {
      const { type, version } = readSignal(event.type, event.data)
      if (type === 'access_changed') {
        access(version)
        bus?.postMessage({ tenant: tenant.id, version })
        return
      }
      const paths = affectedResources(type)
      if (!paths.length) full = true
      for (const resource of paths) affected.add(resource)
      if (batch !== undefined) return
      batch = window.setTimeout(() => {
        sync(full ? [] : [...affected])
        full = false
        affected.clear()
        batch = undefined
      }, 120)
    }

    function connect() {
      if (closed || typeof EventSource === 'undefined') return
      // Native reconnection preserves Last-Event-ID. A permanent close falls back to polling.
      stream = new EventSource(url)
      stream.onopen = () => { live = true }
      stream.onmessage = receive
      for (const type of signalNames) stream.addEventListener(type, receive as EventListener)
      stream.onerror = () => {
        live = false
        if (!closed && stream?.readyState === EventSource.CLOSED) {
          reconnect = window.setTimeout(() => {
            sync([])
            connect()
          }, 30_000)
        }
      }
    }

    connect()
    const poll = window.setInterval(() => {
      if (!live && !document.hidden) sync([])
    }, 30_000)
    return () => {
      closed = true
      stream?.close()
      bus?.close()
      window.clearInterval(poll)
      window.clearTimeout(reconnect)
      window.clearTimeout(batch)
    }
  }, [tenant.id, session.user.id])

  return <Fragment key={generation}>{children}</Fragment>
}
