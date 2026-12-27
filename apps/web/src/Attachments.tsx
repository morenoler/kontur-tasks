import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Download, FileText, Link2, LoaderCircle, Paperclip, Trash2, UploadCloud, X } from 'lucide-react'
import type { IssueDetail, IssueComment } from '../../../packages/contracts/src/types.js'
import type { Attachment } from '../../../packages/contracts/src/attachments.js'
import { acceptedFiles } from '../../../packages/contracts/src/file-types.js'
import { attachmentText } from './attachment-text'
import { useLocale, useText } from './locale'
import { Loading } from './frame'
import { Cancel, Dialog, More, Problem, Submit } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import { useUploads } from './use-uploads'
import './styles/attachments.css'

type Actions = { close: () => void; refresh: () => Promise<void> }
function LinkForm({ path, close, refresh }: Actions & { path: string }) {
  const t = useText(attachmentText)
  const [name, setName] = useState(''),
    [url, setUrl] = useState(''),
    [checked, setChecked] = useState(false)
  const create = useCommand(async () => {
    await refresh()
    close()
  })
  function valid() {
    try {
      const target = new URL(url)
      return (
        name.trim() &&
        url.startsWith('https://') &&
        !target.username &&
        !target.password &&
        !/[\s\\]/u.test(url)
      )
    } catch {
      return false
    }
  }
  return (
    <Dialog title={t('linkTitle')} onClose={close} busy={create.isPending}>
      <form
        className="dialog-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          setChecked(true)
          if (valid() && !create.isPending)
            create.mutate({
              path,
              options: { method: 'POST', body: { kind: 'LINK', filename: name.trim(), url } },
            })
        }}
      >
        <label className="field">
          {t('label')}
          <input
            required
            className="control"
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          {t('address')}
          <input
            required
            className="control"
            type="url"
            maxLength={2048}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <p className="small muted">{t('external')}</p>
        {checked && !valid() && (
          <p className="note error" role="alert">
            {t('invalidLink')}
          </p>
        )}
        {create.error && <Problem reason={create.error} />}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={create.isPending} />
          <Submit busy={create.isPending}>{t('add')}</Submit>
        </div>
      </form>
    </Dialog>
  )
}

function RemoveFile({ item, current, refresh, close }: Actions & { item: Attachment; current?: Attachment }) {
  const t = useText(attachmentText)
  const remove = useCommand(async () => {
    await refresh()
    close()
  })
  const changed = !current || current.version !== item.version || !current.can_remove
  return (
    <Dialog title={t('removeTitle')} onClose={close} busy={remove.isPending}>
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!changed && !remove.isPending)
            remove.mutate(
              { path: '/attachments/' + item.id, options: { method: 'DELETE', version: item.version } },
              { onError: () => void refresh() },
            )
        }}
      >
        <strong className="attachment-name">{item.filename}</strong>
        <p>{t('removeOne')}</p>
        {changed && !remove.isPending ? (
          <p className="note error" role="alert">
            {t('changed')}
          </p>
        ) : (
          remove.error && <Problem reason={remove.error} />
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={remove.isPending} />
          <Submit busy={remove.isPending} danger disabled={changed}>
            {t('confirm')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

function FileRow({ item, remove }: { item: Attachment; remove: () => void }) {
  const t = useText(attachmentText)
  const { api } = useSite()
  const { locale } = useLocale()
  const ready = item.state === 'READY'
  const download = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      const blob = await api.request<Blob>('/attachments/' + item.id + '/content', {
        headers: { Accept: 'application/octet-stream, application/json' },
      })
      const href = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = href
      link.download = item.filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(href), 30000)
    },
  })
  return (
    <li>
      <div className="attachment-row">
        {item.kind === 'LINK' ? <Link2 size={17} aria-hidden /> : <FileText size={17} aria-hidden />}
        <div className="attachment-info">
          {item.url ? (
            <a className="attachment-name" target="_blank" rel="noopener noreferrer" href={item.url}>
              {item.filename}
            </a>
          ) : (
            <>
              <span className="attachment-name">{item.filename}</span>
              <span
                className={'small ' + (item.reason ? 'attachment-error' : 'muted')}
                role={!ready ? 'status' : undefined}
              >
                {new Intl.NumberFormat(locale, { style: 'unit', unit: 'byte', unitDisplay: 'short' }).format(
                  item.size_bytes!,
                )}{' '}
                · {t(item.reason ?? item.state)}
              </span>
            </>
          )}
        </div>
        {ready && !item.url && (
          <button
            type="button"
            className="icon-button"
            title={t('download')}
            aria-label={t('download') + ' · ' + item.filename}
            disabled={download.isPending}
            onClick={() => download.mutate()}
          >
            <Download size={16} aria-hidden />
          </button>
        )}
        {item.can_remove && (
          <button
            type="button"
            className="icon-button"
            title={t('remove')}
            aria-label={t('remove') + ' · ' + item.filename}
            onClick={remove}
          >
            <Trash2 size={15} aria-hidden />
          </button>
        )}
      </div>
      {download.error && <Problem reason={download.error} retry={() => download.mutate()} />}
    </li>
  )
}

export function Attachments({ issue, comment }: { issue: IssueDetail; comment?: IssueComment }) {
  const t = useText(attachmentText)
  const { session } = useSite()
  const invalidate = useInvalidate()
  const input = useRef<HTMLInputElement>(null)
  const [link, setLink] = useState(false),
    [remove, setRemove] = useState<Attachment>(),
    [drag, setDrag] = useState(false)
  const [opened, setOpened] = useState(false)
  const path = '/issues/' + issue.id
  const base = path + '/attachments'
  const read = !comment || !!comment.attachment_count || opened
  const allowed =
    issue.permissions.includes('file.add') &&
    (!comment ||
      ((comment.author.id === session.user.id || issue.permissions.includes('comment.moderate')) &&
        issue.permissions.includes(
          comment.visibility === 'INTERNAL' ? 'comment.internal' : 'comment.shared',
        )))
  const refresh = () => invalidate(base, path + '/comments')
  const list = usePages<Attachment>(base + (comment ? '?comment_id=' + comment.id : ''), read, (items) =>
    items.some((item) => item.state === 'SCANNING') ? 3000 : false,
  )
  const { choose, pending, warning, failures, retry, dismiss } = useUploads(base, comment?.id, refresh)
  if (!allowed && !read) return null
  function files(selection: FileList | null) {
    if (!allowed || !selection?.length) return
    setOpened(true)
    choose(Array.from(selection))
  }
  return (
    <section
      className={'attachments' + (comment ? ' in-comment' : '') + (drag ? ' dragging' : '')}
      aria-label={t(comment ? 'commentFiles' : 'title')}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          e.dataTransfer.dropEffect = allowed ? 'copy' : 'none'
          setDrag(allowed)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        files(e.dataTransfer.files)
      }}
    >
      <div className="attachment-toolbar">
        {!comment && <h3>{t('title')}</h3>}
        {allowed && (
          <>
            <input
              hidden
              type="file"
              multiple
              accept={acceptedFiles}
              ref={input}
              onChange={(e) => {
                files(e.target.files)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              className={'button compact' + (comment ? ' plain' : '')}
              onClick={() => input.current?.click()}
              aria-label={t(comment ? 'comment' : 'files')}
              disabled={!!pending.length}
            >
              <Paperclip aria-hidden size={15} />
              {t('files')}
            </button>
            {!comment && (
              <button type="button" className="button compact plain" onClick={() => setLink(true)}>
                <Link2 aria-hidden size={15} />
                {t('link')}
              </button>
            )}
          </>
        )}
      </div>
      {allowed && (!comment || drag) && (
        <div className="file-drop small muted">
          <UploadCloud size={20} aria-hidden />
          <div>
            {t(drag ? 'drop' : 'hint')}
            <br />
            {t('types')}
          </div>
        </div>
      )}
      {warning && (
        <p className="note error" role="alert">
          {t(warning)}
        </p>
      )}
      {pending.length > 0 && (
        <div className="attachment-progress" role="status">
          <LoaderCircle className="spin" size={16} aria-hidden />
          <span className="attachment-name">
            {t('upload')} · {pending[0]!.file.name}
          </span>
        </div>
      )}
      {failures.map(({ item, error }) => (
        <div key={item.reserve} className="attachment-failure">
          <strong className="attachment-name">{item.file.name}</strong>
          <Problem reason={error} />
          <button
            type="button"
            className="button compact"
            disabled={!!pending.length}
            onClick={() => retry(item)}
          >
            {t('retry')}
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t('dismiss')}
            onClick={() => dismiss(item)}
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      ))}
      {read && list.isPending && <Loading />}
      {read && list.isError && <Problem reason={list.error} retry={() => void list.refetch()} />}
      {read && list.isSuccess && (
        <>
          {!comment && !allowed && !list.items.length && <p className="small muted">{t('empty')}</p>}
          {list.items.length > 0 && (
            <ul className="attachment-list">
              {list.items.map((item) => (
                <FileRow item={item} key={item.id} remove={() => setRemove(item)} />
              ))}
            </ul>
          )}
          <More list={list} />
        </>
      )}
      {link && allowed && <LinkForm path={base} refresh={refresh} close={() => setLink(false)} />}
      {remove && (
        <RemoveFile
          item={remove}
          current={list.items.find((row) => row.id === remove.id)}
          refresh={refresh}
          close={() => setRemove(undefined)}
        />
      )}
    </section>
  )
}
