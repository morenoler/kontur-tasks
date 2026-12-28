import { Plus, Unplug } from 'lucide-react'
import { useState } from 'react'
import type { AlertSource } from '../../../packages/contracts/src/ops-incidents.js'
import type { OpsService } from '../../../packages/contracts/src/ops-services.js'
import { useText } from './locale'
import { incidentText } from './ops-incident-text'
import { alertPath } from './ops-incidents'
import { IssuedSecret, type Issued } from './IntegrationShared'
import { InputField, useServiceQuery, useServiceTime } from './service-common'
import { useCommand, useInvalidate, useSite } from './work-context'
import { Dialog, Cancel, Submit, Problem, requireConfirmation, Blank } from './ui'
import { Loading } from './frame'

type EditorProps = {
  path: string
  source?: AlertSource
  url: string
  close: () => void
  show: (issued: Issued) => void
}
function Editor({ path, source, url, close, show }: EditorProps) {
  const t = useText(incidentText)
  const refresh = useInvalidate()
  const [name, setName] = useState('')
  const save = useCommand<AlertSource>(async (row) => {
    await refresh(path)
    close()
    if (!source) show({ name: row.name, value: row.signing_secret, incomingUrl: url })
  })
  return (
    <Dialog size="small" title={t(source ? 'disable' : 'addSource')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onKeyDown={source ? requireConfirmation : undefined}
        onSubmit={(event) => {
          event.preventDefault()
          if (save.isPending) return
          if (source)
            save.mutate({
              path: '/ops/sources/' + source.id,
              options: { method: 'DELETE', version: source.version },
            })
          else if (name.trim())
            save.mutate({ path, options: { method: 'POST', body: { name: name.trim() } } })
        }}
      >
        {source ? (
          <>
            <strong>{source.name}</strong>
            <p>{t('disableHint')}</p>
          </>
        ) : (
          <>
            <InputField
              label={t('sourceTitle')}
              required
              maxLength={100}
              focus
              value={name}
              onChange={setName}
            />
            <p className="field-hint">{t('sourceHint')}</p>
          </>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} danger={!!source} disabled={!source && !name.trim()}>
            {t(source ? 'disable' : 'create')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

export default function OpsSources({ service }: { service: OpsService }) {
  const t = useText(incidentText)
  const time = useServiceTime()
  const { tenant } = useSite()
  const url = new URL(alertPath(tenant.id), location.origin).href
  const [editor, setEditor] = useState<'new' | AlertSource>()
  const [issued, show] = useState<Issued>()
  const path = '/ops/services/' + service.id + '/sources'
  const sources = useServiceQuery<{ data: AlertSource[] }>(path, service.can_manage)
  if (!service.can_manage) return <Problem reason={{ status: 403 }} />
  if (sources.isError) return <Problem reason={sources.error} retry={() => void sources.refetch()} />
  if (sources.isPending) return <Loading />
  return (
    <div className="svc-stack">
      <div className="svc-between">
        <h3>{t('sources')}</h3>
        {service.can_respond && (
          <button type="button" className="button primary" onClick={() => setEditor('new')}>
            <Plus aria-hidden size={16} />
            {t('addSource')}
          </button>
        )}
      </div>
      {!service.can_respond && <p className="field-hint">{t('needRespond')}</p>}
      <details className="svc-panel">
        <summary>{t('sourceHow')}</summary>
        <div className="svc-stack">
          <dl className="ops-facts">
            <dt>{t('sourceEndpoint')}</dt>
            <dd>
              <code>{url}</code>
            </dd>
            <dt>{t('sourceService')}</dt>
            <dd>
              <code>{service.id}</code>
            </dd>
          </dl>
          <p>{t('sourceSigning')}</p>
          <code className="ops-code">
            POST {url}
            {'\n'}Content-Type: application/json{'\n'}X-Connection-Id: {'<' + t('sourceId') + '>'}
            {'\n'}X-Timestamp: {'<Unix>'}
            {'\n'}X-Signature: sha256={'<hex>'}
            {'\n\n'}
            {JSON.stringify(
              {
                service_id: service.id,
                external_event_id: 'alarms-123',
                fingerprint: 'api.gateway',
                kind: 'FAILURE',
                severity: 'SEV3',
                summary: 'Gateway timeout',
                occurred_at: '2026-10-15T08:30:00Z',
              },
              null,
              2,
            )}
          </code>
          <p>{t('sourceFiltering')}</p>
          <p>{t('sourceRecovery')}</p>
        </div>
      </details>
      {sources.data.data.length === 0 ? (
        <Blank title={t('noSources')} />
      ) : (
        sources.data.data.map((row) => (
          <article key={row.id} className="svc-panel svc-stack">
            <div className="svc-between">
              <div className="svc-line">
                <strong>{row.name}</strong>
                <span className={'badge' + (row.active ? ' positive' : '')}>
                  {t(row.active ? 'sourceActive' : 'sourceRevoked')}
                </span>
              </div>
              {row.active && (
                <button
                  type="button"
                  className="button"
                  aria-label={t('disable') + ' · ' + row.name}
                  onClick={() => setEditor(row)}
                >
                  <Unplug size={16} aria-hidden />
                  {t('disable')}
                </button>
              )}
            </div>
            <p>
              {t('sourceId')} · <code>{row.id}</code>
            </p>
            <time className="field-hint" dateTime={row.created_at}>
              {t('created')} · {time(row.created_at)}
            </time>
          </article>
        ))
      )}
      {editor && (editor !== 'new' || service.can_respond) && (
        <Editor
          path={path}
          source={editor === 'new' ? undefined : editor}
          url={url}
          close={() => setEditor(undefined)}
          show={show}
        />
      )}
      {issued && <IssuedSecret issued={issued} close={() => show(undefined)} />}
    </div>
  )
}
