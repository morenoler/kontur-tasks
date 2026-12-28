import { BlockerReport } from './BlockerReport'
import { Cable, Check, History, Plug2, Plus, Puzzle, Webhook as WebhookIcon } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { blockersManifest, hookEvents } from '../../../packages/contracts/src/integration-options.js'
import type {
  Extension,
  HookDelivery,
  Webhook,
  WebhookInput,
} from '../../../packages/contracts/src/integrations.js'
import { ConnectionSetup, useConnections } from './ConnectionSetup'
import { Connections } from './Connections'
import { Loading } from './frame'
import { Checks, Revoke, useTime } from './IntegrationShared'
import { integrationText } from './integration-text'
import { useText, useTitle } from './locale'
import { canManageTeam } from './organization'
import { Blank, Cancel, Dialog, More, Problem, Submit } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'

function HookDialog({ close }: { close: () => void }) {
  const t = useText(integrationText)
  const { notify, path } = useSite()
  const invalidate = useInvalidate()
  const connections = useConnections()
  const options = connections.receivers
  const filters = usePages<{ id: string; name: string }>('/filters')
  const [id, select] = useState('')
  const [events, pick] = useState<WebhookInput['events']>(['issue.created'])
  const [filter, choose] = useState('')
  const ready = options.some((row) => row.id === id) && !!events.length
  const save = useCommand<Webhook>(async () => {
    await invalidate('/webhooks', '/audit')
    notify(t('webhookAdded'))
    close()
  })
  return (
    <Dialog size="wide" title={t('newWebhook')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!ready || save.isPending) return
          const body: WebhookInput = {
            connection_id: id,
            events,
            filter_id: filter || undefined,
            message_version: 1,
          }
          save.mutate({ path: '/webhooks', options: { method: 'POST', body } })
        }}
      >
        {connections.isPending ? (
          <Loading />
        ) : connections.isError ? (
          <Problem reason={connections.error} retry={() => void connections.refetch()} />
        ) : !options.length ? (
          <div className="integration-row">
            <p>{t('webhookNeeds')}</p>
            <Link className="button" to={path('/admin/integrations')} onClick={close}>
              {t('connections')}
            </Link>
          </div>
        ) : (
          <label className="field">
            {t('connection')}
            <select
              data-focus
              className="control"
              required
              value={id}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">—</option>
              {options.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {c.endpoint}
                </option>
              ))}
            </select>
          </label>
        )}
        <More list={connections} />
        <Checks title="events" items={hookEvents} value={events} set={pick} />
        <label className="field">
          {t('filter')}
          <select className="control" value={filter} onChange={(e) => choose(e.target.value)}>
            <option value="">{t('all')}</option>
            {filters.items.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
        {filters.isError && <Problem reason={filters.error} retry={() => void filters.refetch()} />}
        <More list={filters} />
        <span className="small muted">{t('version')} · 1</span>
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!ready} icon={WebhookIcon}>
            {t('newWebhook')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
function Deliveries({ hook, close }: { hook: Webhook; close: () => void }) {
  const t = useText(integrationText),
    fmt = useTime()
  const list = usePages<HookDelivery>('/webhooks/' + hook.id + '/deliveries?limit=50', true, (rows) =>
    rows.some((row) => row.state === 'PENDING' || row.state === 'PROCESSING') ? 4000 : false,
  )
  return (
    <Dialog size="wide" title={t('deliveries')} onClose={close}>
      <div className="integration-list">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <Problem reason={list.error} retry={() => void list.refetch()} />
        ) : !list.items.length ? (
          <Blank title={t('zeroDeliveries')} icon={History} />
        ) : (
          list.items.map((item) => (
            <div className="integration-item" key={item.id}>
              <div className="integration-row">
                <strong>{fmt(item.created_at)}</strong>
                <span
                  className={
                    'badge ' +
                    (item.state === 'SUCCEEDED'
                      ? 'positive'
                      : item.state === 'FAILED' || item.state === 'UNKNOWN'
                        ? 'amber'
                        : 'blue')
                  }
                >
                  {t(item.state)}
                </span>
                <span className="small">
                  {t('attempts')} · {item.attempt}
                </span>
              </div>
              <code className="small muted">{item.id}</code>
              {item.error_code && <p className="negative">{item.error_code}</p>}
            </div>
          ))
        )}
        <More list={list} />
      </div>
    </Dialog>
  )
}
function Hooks() {
  const t = useText(integrationText)
  const [open, show] = useState<'new' | Webhook>()
  const close = () => show(undefined)
  const list = usePages<Webhook>('/webhooks?limit=50')
  const connections = useConnections()
  const filters = usePages<{ id: string; name: string }>('/filters')
  return (
    <>
      <div className="integration-row">
        <p className="muted">{t('webhookHint')}</p>
        {connections.canSend && (
          <button className="button primary" type="button" onClick={() => show('new')}>
            <Plus size={15} aria-hidden />
            {t('newWebhook')}
          </button>
        )}
      </div>
      <ConnectionSetup list={connections} />
      {connections.isError && <Problem reason={connections.error} retry={() => void connections.refetch()} />}
      <div className="integration-list">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <Problem reason={list.error} retry={() => void list.refetch()} />
        ) : !list.items.length ? (
          <Blank title={t('zeroWebhooks')} icon={WebhookIcon} />
        ) : (
          list.items.map((row) => {
            const conn = connections.items.find((c) => c.id === row.connection_id)
            const filter = filters.items.find((f) => f.id === row.filter_id)
            const label = conn?.name ?? row.connection_id
            const active = row.active && conn?.state !== 'REVOKED'
            return (
              <article className="integration-item" key={row.id}>
                <div className="integration-row">
                  <h2>{label}</h2>
                  <span className={'badge dot ' + (active ? 'positive' : '')}>
                    {t(active ? 'ACTIVE' : 'REVOKED')}
                  </span>
                </div>
                <div className="integration-badges">
                  {row.events.map((name) => (
                    <span className="badge" key={name}>
                      {t(name)}
                    </span>
                  ))}
                </div>
                <p className="small muted">
                  {t('version')} · {row.message_version} ·{' '}
                  {row.filter_id ? (filter?.name ?? t('unknown')) : t('all')}
                </p>
                <div className="integration-buttons">
                  <button type="button" className="button compact" onClick={() => show(row)}>
                    <History size={15} aria-hidden />
                    {t('deliveries')}
                  </button>
                  {active && (
                    <Revoke
                      name={label}
                      id={row.id}
                      version={row.version}
                      kind="webhooks"
                      linked={!!row.extension_id}
                    />
                  )}
                  {row.extension_id && <span className="badge blue">{t('commandReport')}</span>}
                </div>
              </article>
            )
          })
        )}
        <More list={list} />
      </div>
      {open === 'new'
        ? (connections.canSend || connections.keepDraft) && <HookDialog close={close} />
        : open && <Deliveries hook={open} close={close} />}
    </>
  )
}
function Manifest() {
  const t = useText(integrationText)
  return (
    <div className="integration-badges">
      <strong>
        {blockersManifest.provider} · {blockersManifest.version}
      </strong>
      <span className="badge">API {blockersManifest.api_versions.join(', ')}</span>
      <span className="badge">{t('panel')}</span>
      <span className="badge">{blockersManifest.scopes.join(', ')}</span>
    </div>
  )
}
function Extensions() {
  const t = useText(integrationText)
  const { notify } = useSite()
  const invalidate = useInvalidate()
  const [install, show] = useState(false)
  const [agreed, confirm] = useState(false)
  const list = usePages<Extension>('/extensions?limit=100')
  const active = list.items.find((row) => row.active && row.manifest.id === blockersManifest.id)
  const report = list.items.find((row) => row.active && row.manifest.id === 'demo.blocker-report')
  const save = useCommand<Extension>(async () => {
    await invalidate('/extensions', '/issues/', '/audit')
    notify(t('installed'))
    close()
  })
  function close() {
    show(false)
    confirm(false)
    save.reset()
  }
  return (
    <>
      <p className="muted">{t('extensionHint')}</p>
      <div className="integration-list">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <Problem reason={list.error} retry={() => void list.refetch()} />
        ) : (
          <article className="integration-item">
            <div className="integration-row">
              <h2>{t('blockers')}</h2>
              {active && <span className="badge positive dot">{t('ACTIVE')}</span>}
            </div>
            <p>{t('blockersInfo')}</p>
            <Manifest />
            <div className="integration-buttons">
              {active ? (
                <Revoke name={t('blockers')} kind="extensions" id={active.id} version={active.version} />
              ) : (
                <button type="button" className="button primary" onClick={() => show(true)}>
                  <Plug2 size={16} aria-hidden />
                  {t('install')}
                </button>
              )}
            </div>
          </article>
        )}
        {list.isSuccess && <BlockerReport active={report} />}
        <More list={list} />
      </div>
      {install && (
        <Dialog title={t('manifest')} onClose={close} busy={save.isPending}>
          <form
            className="dialog-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (agreed && !save.isPending)
                save.mutate({
                  path: '/extensions',
                  options: { method: 'POST', body: { manifest: blockersManifest, confirmed: true } },
                })
            }}
          >
            <h3>
              {t('blockers')} · {blockersManifest.id}
            </h3>
            <Manifest />
            <p>{t('blockersInfo')}</p>
            <label className="check">
              <input
                data-focus
                type="checkbox"
                required
                checked={agreed}
                onChange={(e) => confirm(e.target.checked)}
              />
              {t('agree')}
            </label>
            {save.isError && <Problem reason={save.error} />}
            <footer className="dialog-actions">
              <Cancel onClick={close} disabled={save.isPending} />
              <Submit busy={save.isPending} disabled={!agreed} icon={Check}>
                {t('install')}
              </Submit>
            </footer>
          </form>
        </Dialog>
      )}
    </>
  )
}
const views = { connections: Connections, webhooks: Hooks, extensions: Extensions }
const tabs = { connections: Cable, webhooks: WebhookIcon, extensions: Puzzle }
export default function Integrations() {
  const t = useText(integrationText)
  const { tenant } = useSite()
  const [params] = useSearchParams()
  const select = params.get('tab')
  const section = select === 'webhooks' || select === 'extensions' ? select : 'connections'
  const View = views[section]
  useTitle(t('integrations'))
  return (
    <section className="page integration-page">
      <header className="page-head">
        <h1>{t('integrations')}</h1>
      </header>
      {canManageTeam(tenant.role) ? (
        <>
          <nav className="view-tabs" aria-label={t('integrations')}>
            {(['connections', 'webhooks', 'extensions'] as const).map((key) => {
              const Icon = tabs[key]
              return (
                <Link
                  key={key}
                  to={key === 'connections' ? '?' : '?tab=' + key}
                  className={'view-tab' + (section === key ? ' active' : '')}
                  aria-current={section === key ? 'page' : undefined}
                >
                  <Icon aria-hidden size={16} />
                  {t(key)}
                </Link>
              )
            })}
          </nav>
          <View />
        </>
      ) : (
        <Problem reason={{ status: 403 }} />
      )}
    </section>
  )
}
