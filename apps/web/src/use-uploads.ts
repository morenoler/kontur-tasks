import { useEffect, useRef, useState } from 'react'
import type { Attachment } from '../../../packages/contracts/src/attachments.js'
import { maxFileSize, maxSelection, mediaForName } from '../../../packages/contracts/src/file-types.js'
import { useSite } from './work-context'

interface Transfer {
  file: File
  selection_id: string
  reserve: string
  upload: string
  complete: string
}
type Warning = 'limit' | 'invalid' | 'busy' | 'unsupported'

export function useUploads(path: string, comment_id: string | undefined, refresh: () => Promise<void>) {
  const { api } = useSite()
  const [warning, setWarning] = useState<Warning>()
  const [pending, setPending] = useState<Transfer[]>([])
  const [failures, setFailures] = useState<{ item: Transfer; error: unknown }[]>([])
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  async function send(item: Transfer, signal: AbortSignal) {
    const { file } = item
    const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
    const sha256 = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
    const record = await api.request<Attachment>(path, {
      method: 'POST',
      idempotencyKey: item.reserve,
      signal,
      body: {
        filename: file.name,
        size_bytes: file.size,
        media_type: mediaForName(file.name),
        sha256,
        selection_id: item.selection_id,
        comment_id,
      },
    })
    const base = '/attachments/' + record.id
    await api.request(base + '/content', {
      method: 'PUT',
      body: file,
      version: record.version,
      idempotencyKey: item.upload,
      signal,
    })
    await api.request(base + '/complete', {
      method: 'POST',
      version: record.version,
      idempotencyKey: item.complete,
      signal,
    })
  }
  function dismiss(item: Transfer) {
    setFailures((previous) => previous.filter((entry) => entry.item !== item))
  }
  async function run(queue: Transfer[]) {
    if (active.current) return setWarning('busy')
    const controller = new AbortController()
    active.current = controller
    setWarning(undefined)
    setPending(queue)
    try {
      // At most one file buffer per panel. A retry keeps all three keys, so
      // losing a response never creates another attachment or scan.
      for (const item of queue) {
        if (controller.signal.aborted) return
        dismiss(item)
        try {
          await send(item, controller.signal)
        } catch (error) {
          if (!controller.signal.aborted) setFailures((previous) => [...previous, { item, error }])
        }
        setPending((previous) => previous.filter((entry) => entry !== item))
      }
      if (!controller.signal.aborted) await refresh()
    } finally {
      active.current = null
      setPending([])
    }
  }
  function choose(files: File[]) {
    if (!files.length) return
    if (files.length > maxSelection) return setWarning('limit')
    if (!globalThis.crypto?.subtle) return setWarning('unsupported')
    if (files.some((f) => !mediaForName(f.name) || f.size > maxFileSize || f.size === 0))
      return setWarning('invalid')
    const selection_id = crypto.randomUUID()
    void run(
      files.map((file) => ({
        file,
        selection_id,
        reserve: crypto.randomUUID(),
        upload: crypto.randomUUID(),
        complete: crypto.randomUUID(),
      })),
    )
  }
  return { pending, failures, warning, choose, dismiss, retry: (item: Transfer) => void run([item]) }
}
