import { KeyRound, Mail, Pencil, Plus, RefreshCw, RotateCw } from 'lucide-react'
import { useState } from 'react'
import type { ServicePortal } from '../../../packages/contracts/src/service.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type {
  ServiceChannel,
  ChannelIssued,
  ChannelEdit,
  ChannelInput,
  ChannelMessage,
  ChannelReceipt,
} from '../../../packages/contracts/src/service-channels.js'
import { channelKinds, messageStates } from '../../../packages/contracts/src/service-channel-options.js'
import { workspacePath } from './api'
import { CopyField, IssuedSecret, type Issued } from './IntegrationShared'
import { useText, common } from './locale'
import { Blank, Dialog, Cancel, Submit, Problem, More } from './ui'
import { Loading } from './frame'
import { InputField, SelectField, CheckField, useServiceTime } from './service-common'
import { channelText } from './service-settings-text'
import { serviceText } from './service-text'
import { queueText } from './queue-text'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import './styles/service-settings.css'

type Props = { portal: ServicePortal; project: ProjectDetail; manage: boolean }
type DialogState = { action: 'create' } | { action: 'edit' | 'rotate'; channel: ServiceChannel }
function path(id: string) {
  return '/service/channels/' + id
}
function endpoint(tenant: { id: string }, id: string) {
  return new URL(workspacePath(tenant, path(id) + '/messages'), location.origin).href
}
function activeServices(portal: ServicePortal, project: ProjectDetail) {
  return portal.services.filter((s) => s.project_id === project.id && s.enabled && !s.stale)
}

function Editor({
  portal,
  project,
  dialog,
  close,
  issued,
}: Props & {
  dialog: DialogState
  close: () => void
  issued: (v: Issued) => void
}) {
  const t = useText(channelText),
    shared = useText(queueText),
    base = useText(common)
  const { notify, tenant } = useSite()
  const refresh = useInvalidate()
  const channel = dialog.action === 'create' ? undefined : dialog.channel
  const rotate = dialog.action === 'rotate'
  const choices = channelKinds.filter((k) => portal.channels.includes(k))
  const services = activeServices(portal, project)
  const [name, rename] = useState(channel?.name ?? '')
  const [kind, pick] = useState(channel?.kind ?? choices[0] ?? 'EMAIL')
  const [selected, choose] = useState(channel?.request_type_id ?? services[0]?.id ?? '')
  const [enabled, enable] = useState(channel?.enabled ?? true)
  const allowed = portal.enabled && choices.includes(kind) && services.some((s) => s.id === selected)
  const valid = rotate || (!!name.trim() && (allowed || (!enabled && selected === channel?.request_type_id)))
  const save = useCommand<ChannelIssued>((result) => {
    void refresh('/service/projects/' + project.id + '/channels')
    close()
    if (rotate || !channel)
      issued({ name: result.name, value: result.signing_secret, incomingUrl: endpoint(tenant, result.id) })
    else notify(t('saved'))
  })
  return (
    <Dialog title={t(rotate ? 'rotate' : channel ? 'edit' : 'new')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid || save.isPending) return
          if (dialog.action === 'rotate')
            save.mutate({
              path: path(dialog.channel.id) + '/rotate',
              options: { method: 'POST', body: {}, version: dialog.channel.version },
            })
          else if (channel) {
            const body: ChannelEdit = {
              name: name.trim(),
              enabled,
              ...(selected !== channel.request_type_id ? { request_type_id: selected } : {}),
            }
            save.mutate({
              path: path(channel.id),
              options: { method: 'PATCH', body, version: channel.version },
            })
          } else {
            const body: ChannelInput = {
              name: name.trim(),
              enabled,
              portal_id: portal.id,
              kind,
              request_type_id: selected,
            }
            save.mutate({
              path: '/service/projects/' + project.id + '/channels',
              options: { method: 'POST', body },
            })
          }
        }}
      >
        {rotate ? (
          <>
            <strong>{channel?.name}</strong>
            <p className="note warning">{t('warn')}</p>
          </>
        ) : (
          <>
            <InputField label={t('name')} value={name} onChange={rename} focus required maxLength={120} />
            <SelectField
              label={t('kind')}
              value={kind}
              onChange={(v) => pick(channelKinds.find((k) => k === v) ?? kind)}
              disabled={!!channel}
              required
            >
              {(channel ? [channel.kind] : choices).map((k) => (
                <option key={k} value={k}>
                  {shared(k)}
                </option>
              ))}
            </SelectField>
            <SelectField label={t('type')} value={selected} onChange={choose} required>
              {!services.some((s) => s.id === selected) && (
                <option disabled value={selected}>
                  {t('missingType')}
                </option>
              )}
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </SelectField>
            <CheckField label={t('enable')} checked={enabled} onChange={enable} />
            {!allowed && (
              <p role="status" className="note warning">
                {t(!portal.enabled || !choices.includes(kind) ? 'off' : 'missing')}
              </p>
            )}
          </>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!valid} danger={rotate}>
            {rotate ? t('rotate') : base(channel ? 'save' : 'create')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

function Inbox({ root, portal, channels }: { root: string; portal: string; channels: ServiceChannel[] }) {
  const t = useText(channelText),
    queue = useText(queueText),
    shared = useText(serviceText),
    time = useServiceTime()
  const [filter, state] = useState(''),
    [source, choose] = useState('')
  const params = new URLSearchParams({ portal_id: portal, limit: '25' })
  if (filter) params.set('state', filter)
  if (source) params.set('channel_id', source)
  const rows = usePages<ChannelMessage>(root + '/messages?' + params, true, () => 30000)
  const refresh = useInvalidate(),
    { notify } = useSite()
  const retry = useCommand<ChannelReceipt>(async (result) => {
    notify(t(result.reason ?? result.state))
    await refresh(root + '/messages', '/service/queues')
  })
  return (
    <section className="svc-stack svc-panel">
      <header className="svc-between">
        <h3>{t('inbox')}</h3>
        <button
          type="button"
          className="button plain"
          disabled={rows.isFetching}
          onClick={() => void rows.refetch()}
        >
          <RefreshCw size={16} aria-hidden />
          {shared('reload')}
        </button>
      </header>
      <div className="grid-pair">
        <SelectField label={t('state')} value={filter} onChange={state}>
          <option value="">{t('all')}</option>
          {messageStates.map((s) => (
            <option key={s} value={s}>
              {t(s)}
            </option>
          ))}
        </SelectField>
        <SelectField label={t('source')} value={source} onChange={choose}>
          <option value="">{t('channels')}</option>
          {channels.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </SelectField>
      </div>
      {retry.isError && <Problem reason={retry.error} />}
      {rows.isError ? (
        <Problem reason={rows.error} retry={() => void rows.refetch()} />
      ) : rows.isPending ? (
        <Loading />
      ) : !rows.items.length ? (
        <p className="muted">{t('noMessages')}</p>
      ) : (
        <>
          {rows.items.some((m) => m.state === 'QUARANTINED') && (
            <p className="small muted">{t('quarantine')}</p>
          )}
          {rows.items.map((m) => (
            <article key={m.id} className="svc-row svc-mail-message">
              <div className="svc-mail-data">
                <div className="svc-line">
                  <span className={'badge ' + (m.state === 'PROCESSED' ? 'positive' : 'amber')}>
                    {t(m.state)}
                  </span>
                  <strong>{m.sender_email}</strong>
                </div>
                {m.subject && <span>{m.subject}</span>}
                {m.reason && <span>{t(m.reason)}</span>}
                <span className="small muted">
                  {channels.find((c) => c.id === m.channel_id)?.name ?? queue(m.kind)} · {time(m.created_at)}{' '}
                  · {t('attempts')} {m.attempts}
                </span>
                <span className="small muted">
                  {t('id')} · {m.external_event_id}
                </span>
              </div>
              {m.state !== 'PROCESSED' && (
                <button
                  type="button"
                  className="button"
                  disabled={retry.isPending}
                  onClick={() =>
                    retry.mutate({
                      path: '/service/messages/' + m.id + '/retry',
                      options: { method: 'POST', body: {}, version: m.version },
                    })
                  }
                >
                  <RotateCw aria-hidden size={16} />
                  {t('retry')}
                </button>
              )}
            </article>
          ))}
          <More list={rows} />
        </>
      )}
    </section>
  )
}

export default function ServiceChannels(props: Props) {
  const { portal, project, manage } = props
  const { tenant } = useSite()
  const t = useText(channelText),
    base = useText(common),
    shared = useText(serviceText),
    queue = useText(queueText)
  const [dialog, open] = useState<DialogState>()
  const [secret, issue] = useState<Issued>()
  const root = '/service/projects/' + project.id
  const rows = usePages<ServiceChannel>(root + '/channels?portal_id=' + portal.id + '&limit=100', manage)
  if (!manage) return null
  if (rows.isError) return <Problem reason={rows.error} retry={() => void rows.refetch()} />
  if (rows.isPending) return <Loading />
  const hint =
    !portal.enabled || !channelKinds.some((k) => portal.channels.includes(k))
      ? 'off'
      : !activeServices(portal, project).length
        ? 'missing'
        : null
  return (
    <section className="svc-stack">
      <header className="svc-between">
        <h2>{shared('channels')}</h2>
        <button
          type="button"
          className="button primary"
          disabled={!!hint}
          onClick={() => open({ action: 'create' })}
        >
          <Plus size={16} aria-hidden />
          {t('new')}
        </button>
      </header>
      <p className="small muted">{t(hint ?? 'setup')}</p>
      {!rows.items.length ? (
        <Blank icon={Mail} title={t('empty')} />
      ) : (
        <>
          <div className="svc-grid">
            {rows.items.map((c) => {
              const service = portal.services.find((s) => s.id === c.request_type_id)
              const live =
                c.enabled &&
                portal.enabled &&
                portal.channels.includes(c.kind) &&
                service?.enabled &&
                !service.stale
              return (
                <article className="svc-panel svc-stack" key={c.id}>
                  <div className="svc-between">
                    <h3>{c.name}</h3>
                    <span className={'badge ' + (live ? 'positive' : 'amber')}>
                      {shared(live ? 'enabled' : 'disabled')}
                    </span>
                  </div>
                  <span className="small muted">
                    {queue(c.kind)} · {service?.name ?? t('missingType')}
                  </span>
                  <CopyField title="inbound" value={endpoint(tenant, c.id)} />
                  <div className="svc-actions">
                    <button
                      type="button"
                      className="button"
                      onClick={() => open({ action: 'edit', channel: c })}
                    >
                      <Pencil size={15} aria-hidden />
                      {base('edit')}
                    </button>
                    <button
                      type="button"
                      className="button plain"
                      onClick={() => open({ action: 'rotate', channel: c })}
                    >
                      <KeyRound size={15} aria-hidden />
                      {t('rotate')}
                    </button>
                  </div>
                </article>
              )
            })}
          </div>
          <More list={rows} />
          <p className="small muted">{t('signed')}</p>
          <Inbox root={root} channels={rows.items} portal={portal.id} />
        </>
      )}
      {dialog && <Editor {...props} dialog={dialog} close={() => open(undefined)} issued={issue} />}
      {secret && <IssuedSecret issued={secret} close={() => issue(undefined)} />}
    </section>
  )
}
