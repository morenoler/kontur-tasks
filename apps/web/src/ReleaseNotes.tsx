import { useFeature } from './features'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Download, ExternalLink, Eye, FileText, Save } from 'lucide-react'
import type { Release } from '../../../packages/contracts/src/releases.js'
import type {
  NotesInput,
  ReleaseNotes as File,
  ReleaseTemplate,
} from '../../../packages/contracts/src/development.js'
import type { ServiceOption } from '../../../packages/contracts/src/provider-actions.js'
import { useText } from './locale'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import { Dialog, Cancel, Submit, Problem, More, requireConfirmation } from './ui'
import { Markdown } from './Markdown'
import { deliveryText } from './delivery-text'
import { downloadNotes, fields, previewBlocks } from './delivery-model'
import './styles/delivery.css'

function Preview({ file }: { file: File }) {
  const t = useText(deliveryText)
  const [source, toggle] = useState(false)
  return (
    <div className="notes-preview">
      <div className="delivery-row">
        <strong title={file.filename}>
          <FileText size={16} aria-hidden /> {file.format === 'HTML' ? 'HTML' : 'Markdown'}
        </strong>
        <button
          type="button"
          className="button plain compact"
          aria-pressed={source}
          onClick={() => toggle(!source)}
        >
          {t(source ? 'preview' : 'source')}
        </button>
      </div>
      <div className="notes-body" tabIndex={0} aria-label={t('preview')}>
        {source ? (
          <pre>{file.content}</pre>
        ) : file.format === 'MARKDOWN' ? (
          <Markdown>{file.content}</Markdown>
        ) : (
          previewBlocks(file.content).map((block, index) =>
            block.kind === 'li' ? <p key={index}>• {block.value}</p> : <h3 key={index}>{block.value}</h3>,
          )
        )}
      </div>
    </div>
  )
}
function Dispatch({ file, path }: { file: File; path: string }) {
  const { key, api } = useSite()
  const t = useText(deliveryText)
  const url = path + '/' + file.preview_id
  const status = useQuery({
    queryKey: [...key, url],
    queryFn: ({ signal }) => api.request<File>(url, { signal }),
    refetchInterval: (query) =>
      ['PENDING', 'PROCESSING'].includes(query.state.data?.delivery_state ?? '') ? 2500 : false,
    retry: false,
  })
  const current = status.data ?? file
  if (status.isError) return <Problem reason={status.error} retry={() => void status.refetch()} />
  return (
    <div className="delivery-row" role="status">
      <strong>{current.delivery_state && t(current.delivery_state)}</strong>
      {current.draft_url ? (
        <a className="button compact" target="_blank" rel="noopener noreferrer" href={current.draft_url}>
          {t('draft')}
          <ExternalLink size={14} aria-hidden />
        </a>
      ) : (
        <button
          className="button plain compact"
          type="button"
          disabled={status.isFetching}
          onClick={() => void status.refetch()}
        >
          {t('refresh')}
        </button>
      )}
    </div>
  )
}
type Props = { release: Release; manage: boolean; close: () => void }
export default function ReleaseNotes({ release, manage, close }: Props) {
  const t = useText(deliveryText)
  const { notify } = useSite()
  const invalidate = useInvalidate()
  const base = '/projects/' + release.project_id,
    path = '/releases/' + release.id + '/notes'
  const list = usePages<ReleaseTemplate>(base + '/release-templates?limit=100')
  const integrations = useFeature('INTEGRATIONS')
  const services = usePages<ServiceOption>(
    base + '/service-options?limit=100',
    integrations && manage && !release.archived_at,
  )
  const available = (integrations && !services.isError ? services.items : []).filter(
    (row) => row.provider === 'CONFLUENCE' && row.can_write,
  )
  const [template, pick] = useState('')
  const [title, rename] = useState('')
  const [selected, select] = useState<NotesInput['fields']>(['key', 'summary'])
  const [group, groupBy] = useState(true)
  const [format, change] = useState<NotesInput['format']>('MARKDOWN')
  const [connection_id, connect] = useState('')
  const [space, target] = useState('')
  const [file, preview] = useState<File | null>(null)
  const [accepted, approve] = useState(false)
  const destination = available.find((x) => x.id === connection_id)
  const save = useCommand<ReleaseTemplate>(async (created) => {
    rename('')
    pick(created.id)
    await invalidate(base + '/release-templates')
    notify(t('templateSaved'))
  })
  const build = useCommand<File>((result) => {
    preview(result)
    approve(false)
  })
  const busy = save.isPending || build.isPending
  const settings = { fields: selected, group_by: group ? ('TYPE' as const) : ('NONE' as const) }
  function apply(id: string) {
    pick(id)
    const source = list.items.find((x) => x.id === id)
    if (source) {
      select(source.fields)
      groupBy(source.group_by === 'TYPE')
    }
  }
  function render() {
    const body: NotesInput = { ...settings, format }
    if (connection_id) {
      if (!destination || !space.trim()) return
      body.destination = { connection_id, space: space.trim() }
      if (file?.preview_id) {
        if (!accepted || file.delivery_id) return
        body.confirmed_preview_id = file.preview_id
      }
    }
    build.mutate({ path, options: { method: 'POST', body } })
  }
  return (
    <Dialog
      className="notes-dialog"
      size="wide"
      title={t('notes') + ' · ' + release.name}
      busy={busy}
      onClose={close}
    >
      <form
        className="dialog-form delivery-form"
        onKeyDownCapture={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy && selected.length) render()
        }}
      >
        {!file ? (
          <>
            <p className="muted small">{t(release.state === 'RELEASED' ? 'released' : 'planned')}</p>
            <div className="grid-pair">
              <label className="field">
                {t('template')}
                <select
                  className="control"
                  data-focus
                  value={template}
                  onChange={(event) => apply(event.target.value)}
                  disabled={busy}
                >
                  <option value="">{t('custom')}</option>
                  {list.items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                {t('format')}
                <select
                  className="control"
                  value={format}
                  onChange={(event) => change(event.target.value === 'HTML' ? 'HTML' : 'MARKDOWN')}
                  disabled={busy}
                >
                  <option value="MARKDOWN">Markdown</option>
                  <option value="HTML">HTML</option>
                </select>
              </label>
            </div>
            {list.isError && <Problem reason={list.error} retry={() => void list.refetch()} />}
            <More list={list} />
            <fieldset className="notes-fields" disabled={busy}>
              <legend>{t('fields')}</legend>
              {fields.map((name) => (
                <label key={name}>
                  <input
                    type="checkbox"
                    checked={selected.includes(name)}
                    onChange={(event) => {
                      pick('')
                      select(
                        event.target.checked
                          ? [...selected, name]
                          : selected.filter((field) => field !== name),
                      )
                    }}
                  />
                  {t(name)}
                </label>
              ))}
            </fieldset>
            <label className="notes-choice">
              <input
                type="checkbox"
                checked={group}
                disabled={busy}
                onChange={(event) => {
                  pick('')
                  groupBy(event.target.checked)
                }}
              />
              {t('grouped')}
            </label>
            {manage && (
              <>
                <div className="notes-template">
                  <label className="field">
                    {t('templateName')}
                    <input
                      className="control"
                      maxLength={120}
                      value={title}
                      disabled={busy}
                      onChange={(event) => rename(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="button"
                    disabled={busy || !title.trim() || !selected.length}
                    onClick={() =>
                      save.mutate({
                        path: base + '/release-templates',
                        options: { method: 'POST', body: { ...settings, name: title.trim() } },
                      })
                    }
                  >
                    <Save size={16} aria-hidden />
                    {t('saveTemplate')}
                  </button>
                </div>
                {save.isError && <Problem reason={save.error} />}
              </>
            )}
            {integrations && services.isError && (
              <Problem reason={services.error} retry={() => void services.refetch()} />
            )}
            {manage && available.length > 0 && (
              <div className="grid-pair">
                <label className="field">
                  {t('destination')}
                  <select
                    className="control"
                    value={connection_id}
                    disabled={busy}
                    onChange={(event) => connect(event.target.value)}
                  >
                    <option value="">{t('fileOnly')}</option>
                    {available.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
                {connection_id && (
                  <label className="field">
                    {t('space')}
                    <input
                      className="control"
                      required
                      maxLength={128}
                      pattern="[a-zA-Z0-9_\-]+"
                      disabled={busy}
                      value={space}
                      onChange={(event) => target(event.target.value)}
                    />
                  </label>
                )}
              </div>
            )}
            {integrations && <More list={services} />}
          </>
        ) : (
          <>
            <Preview file={file} />
            {file.preview_id && (
              <div className="notes-destination">
                <strong>
                  {destination?.name} · {space}
                </strong>
                {file.delivery_id ? (
                  <Dispatch file={file} path={path} />
                ) : (
                  <>
                    <p>{t('review')}</p>
                    <label className="notes-choice">
                      <input
                        type="checkbox"
                        required
                        checked={accepted}
                        disabled={busy}
                        onChange={(event) => approve(event.target.checked)}
                      />
                      {t('confirm')}
                    </label>
                  </>
                )}
              </div>
            )}
          </>
        )}
        {build.isError && <Problem reason={build.error} />}
        <footer className="dialog-actions">
          {!file ? (
            <>
              <Cancel onClick={close} disabled={busy} />
              <Submit
                busy={build.isPending}
                disabled={
                  save.isPending || !selected.length || (!!connection_id && (!destination || !space.trim()))
                }
                icon={Eye}
              >
                {t('preview')}
              </Submit>
            </>
          ) : (
            <>
              {!file.delivery_id && (
                <button
                  type="button"
                  className="button plain"
                  disabled={busy}
                  onClick={() => {
                    build.reset()
                    preview(null)
                    approve(false)
                  }}
                >
                  {t('adjust')}
                </button>
              )}
              <button
                type="button"
                className={'button' + (file.preview_id ? '' : ' primary')}
                onClick={() => downloadNotes(file)}
              >
                <Download size={16} aria-hidden />
                {t('download')} {file.format === 'HTML' ? 'HTML' : 'Markdown'}
              </button>
              {file.preview_id && !file.delivery_id && (
                <Submit busy={build.isPending} disabled={!accepted || !destination} icon={Check}>
                  {t('createDraft')}
                </Submit>
              )}
              {file.delivery_id && (
                <button className="button" type="button" onClick={close}>
                  {t('close')}
                </button>
              )}
            </>
          )}
        </footer>
      </form>
    </Dialog>
  )
}
