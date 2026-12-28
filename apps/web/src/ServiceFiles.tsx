import { useQueries } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Paperclip, X, Download } from 'lucide-react'
import type { ServiceUpload } from '../../../packages/contracts/src/service-uploads.js'
import type { PortalFile } from '../../../packages/contracts/src/service.js'
import {
  acceptedFiles,
  maxFileSize,
  maxSelection,
  mediaForName,
} from '../../../packages/contracts/src/file-types.js'
import { useSite } from './work-context'
import { workspacePath } from './api'
import { serviceText } from './service-text'
import { common, useText } from './locale'
import { Problem } from './ui'

type Scope =
  | { portal: string; form_revision_id: string }
  | { portal: string; request_id: string }
  | { agent_request_id: string }
type Slot = {
  file: File
  reserve: string
  content: string
  complete: string
  result?: ServiceUpload
  error?: unknown
}
export function useServiceFiles(scope: Scope) {
  const { api, key } = useSite()
  const [slots, setSlots] = useState<Slot[]>([])
  const [error, setError] = useState<'tooMany' | 'badFile'>()
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      active.current?.abort()
    },
    [],
  )
  const agent = 'agent_request_id' in scope
  const base = agent ? '/service/uploads' : scope.portal + '/uploads'
  const create = agent ? '/service/requests/' + scope.agent_request_id + '/uploads' : base
  const scans = useQueries({
    queries: slots.map((slot) => {
      const path = base + '/' + (slot.result?.id ?? slot.reserve)
      return {
        queryKey: [...key, path],
        enabled: slot.result?.state === 'SCANNING' || slot.result?.state === 'PENDING',
        queryFn: ({ signal }: { signal: AbortSignal }) => api.request<ServiceUpload>(path, { signal }),
        refetchInterval: (query: { state: { data?: ServiceUpload } }) =>
          query.state.data?.state === 'READY' || query.state.data?.state === 'REJECTED' ? false : 2000,
        gcTime: 0,
      }
    }),
  })
  function reset() {
    active.current?.abort()
    active.current = null
    setSlots([])
    setError(undefined)
    setBusy(false)
  }
  async function upload(slot: Slot, signal: AbortSignal) {
    const { file } = slot
    const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
    const sha256 = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
    const binding = agent
      ? {}
      : 'request_id' in scope
        ? { request_id: scope.request_id }
        : { form_revision_id: scope.form_revision_id }
    const record = await api.request<ServiceUpload>(create, {
      method: 'POST',
      signal,
      idempotencyKey: slot.reserve,
      body: {
        filename: file.name,
        size_bytes: file.size,
        media_type: mediaForName(file.name),
        sha256,
        ...binding,
      },
    })
    const path = base + '/' + record.id
    await api.request(path + '/content', {
      method: 'PUT',
      version: record.version,
      idempotencyKey: slot.content,
      body: file,
      signal,
    })
    return api.request<ServiceUpload>(path + '/complete', {
      method: 'POST',
      version: record.version,
      idempotencyKey: slot.complete,
      signal,
    })
  }
  async function run(items: Slot[]) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    for (const item of items) {
      if (controller.signal.aborted) return
      const change = (patch: Partial<Slot>) => {
        if (!controller.signal.aborted)
          setSlots((before) =>
            before.map((row) => (row.reserve === item.reserve ? { ...row, ...patch } : row)),
          )
      }
      change({ error: undefined })
      try {
        change({ result: await upload(item, controller.signal) })
      } catch (reason) {
        change({ error: reason })
      }
    }
    if (active.current === controller) {
      active.current = null
      setBusy(false)
    }
  }
  function choose(files: File[]) {
    if (!files.length || active.current) return
    if (slots.length + files.length > maxSelection) return setError('tooMany')
    if (
      !globalThis.crypto?.subtle ||
      files.some((file) => !mediaForName(file.name) || !file.size || file.size > maxFileSize)
    )
      return setError('badFile')
    const rows = files.map((file) => ({
      file,
      reserve: crypto.randomUUID(),
      content: crypto.randomUUID(),
      complete: crypto.randomUUID(),
    }))
    setSlots([...slots, ...rows])
    setError(undefined)
    void run(rows)
  }
  const entries = slots.map((slot, i) => ({
    slot,
    result: scans[i]?.data ?? slot.result,
    error: slot.error ?? scans[i]?.error,
    retry: () => (slot.error ? void run([slot]) : void scans[i]?.refetch()),
  }))
  const ids = entries.flatMap(({ result, error }) => (!error && result?.state === 'READY' ? [result.id] : []))
  return {
    busy,
    entries,
    error,
    ids,
    ready: !busy && ids.length === slots.length,
    choose,
    reset,
    remove: (value: Slot) => setSlots((rows) => rows.filter((slot) => slot !== value)),
  }
}
export function FilePicker({
  files,
  disabled = false,
  preview = false,
}: {
  files: ReturnType<typeof useServiceFiles>
  disabled?: boolean
  preview?: boolean
}) {
  const t = useText(serviceText)
  const base = useText(common)
  if (preview && !files.entries.length) return null
  return (
    <div className="svc-stack svc-upload">
      {!preview && (
        <label className="field">
          {t('addFiles')}
          <input
            type="file"
            className="control"
            disabled={disabled || files.busy}
            multiple
            accept={acceptedFiles}
            onChange={(event) => {
              files.choose(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          <span className="field-hint">{acceptedFiles.split(',').join(', ')} · 25 MB</span>
        </label>
      )}
      {!preview && files.error && (
        <p role="alert" className="field-error">
          {t(files.error)}
        </p>
      )}
      {files.entries.map(({ slot, result, error, retry }) => (
        <div key={slot.reserve} className="svc-line">
          <Paperclip size={15} aria-hidden />
          <span>{slot.file.name}</span>
          {error ? (
            <Problem reason={error} retry={retry} />
          ) : (
            <span
              role="status"
              className={'small ' + (result?.state === 'REJECTED' ? 'field-error' : 'muted')}
            >
              {t(result?.state === 'REJECTED' ? 'failed' : result?.state === 'READY' ? 'ready' : 'busy')}
            </span>
          )}
          {!preview && (
            <button
              type="button"
              className="icon-button"
              disabled={disabled || files.busy}
              aria-label={base('delete') + ' · ' + slot.file.name}
              onClick={() => files.remove(slot)}
            >
              <X size={15} aria-hidden />
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
export function PortalFiles({ files, route }: { files: PortalFile[]; route: string }) {
  const t = useText(serviceText)
  const { tenant } = useSite()
  if (!files.length) return null
  return (
    <div className="svc-stack" aria-label={t('files')}>
      {files.map((file) => (
        <a
          key={file.id}
          className="svc-line"
          download={file.filename}
          href={workspacePath(tenant, route + '/attachments/' + file.id)}
          aria-label={t('downloads') + ' · ' + file.filename}
        >
          <Download size={15} aria-hidden />
          {file.filename}
        </a>
      ))}
    </div>
  )
}
