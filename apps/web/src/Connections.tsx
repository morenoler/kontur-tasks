import { ConnectionSetup, useConnections } from './ConnectionSetup'
import { ChatMappings, ProviderManifest } from './ProviderAdmin'
import { providerText } from './provider-text'
import { useQuery } from '@tanstack/react-query'
import { Cable, Plus, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { connectionScopes, providers } from '../../../packages/contracts/src/integration-options.js'
import type { Connection, ConnectionInput } from '../../../packages/contracts/src/integrations.js'
import type { Member } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { secureReceiver, toggle } from './integration-model'
import { integrationText, devSyncText } from './integration-text'
import { Checks, CopyField, IssuedSecret, Revoke, useTime, type Issued } from './IntegrationShared'
import { useText } from './locale'
import { useProjects } from './project-context'
import { Blank, Cancel, Dialog, More, Problem, Submit } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'

function Connect({
  close,
  issue,
  list,
}: {
  close: () => void
  issue: (value: Issued) => void
  list: ReturnType<typeof useConnections>
}) {
  const t = useText(integrationText),
    sync = useText(devSyncText)
  const {
    session: { user },
  } = useSite()
  const projects = useProjects()
  const people = usePages<Member>('/members?limit=100')
  const invalidate = useInvalidate()
  const [name, rename] = useState('')
  const [provider, select] = useState<ConnectionInput['provider']>('WEBHOOK')
  const [project_ids, pick] = useState<string[]>([])
  const [reader_ids, choose] = useState<string[]>([])
  const [permissions, grant] = useState<ConnectionInput['scopes']>(['read'])
  const [account, identify] = useState('')
  const [endpoint, address] = useState('')
  const [minutes, age] = useState(1440)
  const dev = provider === 'GITHUB' || provider === 'GITLAB'
  const native = useText(providerText)
  const chat = provider === 'SLACK' || provider === 'TEAMS'
  const webhooks =
    list.canSend || (list.keepDraft && !!list.data?.pages[0]?.capabilities?.webhook_destinations)
  const available = connectionScopes.filter((scope) => scope !== 'send' || webhooks || chat)
  const scopes = permissions.filter((scope) => available.includes(scope))
  const needsToken = chat && scopes.includes('send')
  const sends = !chat && scopes.includes('send')
  const allowed = !sends || secureReceiver(endpoint)
  const ready =
    list.canConnect &&
    name.trim() &&
    account.trim() &&
    scopes.length > 0 &&
    project_ids.length > 0 &&
    allowed &&
    (!dev || (Number.isInteger(minutes) && minutes > 0 && minutes <= 525600))
  const save = useCommand<Connection & { signing_secret?: string }>((result) => {
    issue({ name: result.name, value: result.signing_secret, connection_id: result.id })
    void invalidate('/connections', '/audit')
  })
  return (
    <Dialog size="wide" title={t('newConnection')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          if (!ready || save.isPending) return
          const form = new FormData(e.currentTarget)
          const signing_secret = String(form.get('signing') ?? '').trim() || undefined,
            access_token = String(form.get('access') ?? '').trim() || undefined
          const body: ConnectionInput = {
            name: name.trim(),
            provider,
            project_ids,
            reader_ids,
            scopes,
            external_account: account.trim(),
            endpoint: sends ? endpoint.trim() : undefined,
            signing_secret,
            access_token,
            ...(dev ? { max_age_minutes: minutes } : {}),
          }
          save.mutate({ path: '/connections', options: { method: 'POST', body } })
        }}
      >
        <div className="grid-pair">
          <label className="field">
            {t('connectionName')}
            <input
              data-focus
              className="control"
              required
              maxLength={120}
              value={name}
              onChange={(e) => rename(e.target.value)}
            />
          </label>
          <label className="field">
            {t('provider')}
            <select
              className="control"
              value={provider}
              onChange={(e) => select(e.target.value as ConnectionInput['provider'])}
            >
              {providers.map((name) => (
                <option key={name} value={name}>
                  {t(name)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          {t('externalAccount')}
          <input
            className="control"
            value={account}
            onChange={(e) => identify(e.target.value)}
            required
            maxLength={255}
            spellCheck={false}
          />
          <span className="field-hint">
            {dev
              ? native('repository')
              : provider === 'SLACK'
                ? native('slack')
                : provider === 'TEAMS'
                  ? native('teams')
                  : provider === 'CONFLUENCE'
                    ? native('confluence')
                    : t('accountHint')}
          </span>
        </label>
        {dev && (
          <label className="field">
            {sync('minutes')}
            <input
              type="number"
              step={1}
              min={1}
              max={525600}
              className="control"
              required
              value={minutes || ''}
              onChange={(e) => age(Number(e.target.value))}
            />
            <span className="field-hint">{sync('syncHint')}</span>
          </label>
        )}
        <Checks title="permissions" items={available} value={scopes} set={grant} />
        {sends && (
          <label className="field">
            {t('endpoint')}
            <input
              type="url"
              required
              spellCheck={false}
              autoComplete="off"
              className="control"
              value={endpoint}
              maxLength={2048}
              aria-invalid={!!endpoint && !allowed}
              placeholder="https://hooks.example.org/events"
              onChange={(e) => address(e.target.value)}
            />
            {endpoint && !allowed && (
              <span className="field-error" role="alert">
                {t('invalidEndpoint')}
              </span>
            )}
            <span className="field-hint">{t('endpointHint')}</span>
          </label>
        )}
        <fieldset className="integration-checks">
          <legend>
            {t('projects')} · {project_ids.length}/100
          </legend>
          {projects.isPending ? (
            <Loading />
          ) : projects.isError ? (
            <Problem reason={projects.error} retry={() => void projects.refetch()} />
          ) : (
            projects.items
              .filter((row) => !row.archived_at)
              .map((row) => (
                <label key={row.id}>
                  <input
                    type="checkbox"
                    checked={project_ids.includes(row.id)}
                    disabled={project_ids.length >= 100 && !project_ids.includes(row.id)}
                    onChange={(e) => pick(toggle(project_ids, row.id, e.target.checked))}
                  />
                  {row.key} · {row.name}
                </label>
              ))
          )}
          <More list={projects} />
        </fieldset>
        <details className="integration-detail">
          <summary>
            {t('readers')} · {reader_ids.length}
          </summary>
          <p className="field-hint">{t('readersHint')}</p>
          <fieldset className="integration-checks">
            <legend>{t('membership')}</legend>
            {people.isPending ? (
              <Loading />
            ) : people.isError ? (
              <Problem reason={people.error} retry={() => void people.refetch()} />
            ) : (
              people.items
                .filter((row) => row.state === 'ACTIVE' && row.user_id !== user.id && row.role !== 'customer')
                .map((row) => (
                  <label key={row.user_id}>
                    <input
                      type="checkbox"
                      checked={reader_ids.includes(row.user_id)}
                      disabled={reader_ids.length >= 500 && !reader_ids.includes(row.user_id)}
                      onChange={(e) => choose(toggle(reader_ids, row.user_id, e.target.checked))}
                    />
                    {row.name}
                  </label>
                ))
            )}
            <More list={people} />
          </fieldset>
        </details>
        <details className="integration-detail" open={needsToken || undefined}>
          <summary>{t('credentials')}</summary>
          {needsToken && <p className="field-hint">{native('tokenHint')}</p>}
          <label className="field">
            {t('accessToken')}
            <input
              className="control"
              type="password"
              maxLength={16384}
              name="access"
              required={needsToken}
              autoComplete="new-password"
            />
          </label>
          <label className="field">
            {t('signingSecret')}
            <input
              className="control"
              type="password"
              minLength={16}
              maxLength={4096}
              name="signing"
              autoComplete="new-password"
            />
            <span className="field-hint">{t('secretHint')}</span>
          </label>
        </details>
        {list.isError && <Problem reason={list.error} retry={() => void list.refetch()} />}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!ready} icon={Cable}>
            {t('newConnection')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
function ConnectionRow({ row, blocked }: { row: Connection; blocked: boolean }) {
  const { key, api } = useSite()
  const projects = useProjects()
  const t = useText(integrationText),
    fmt = useTime()
  const path = '/connections/' + row.id + '/health'
  const status = useQuery({
    queryKey: [...key, path],
    queryFn: ({ signal }) => api.request<Connection>(path, { signal }),
    enabled: false,
  })
  const entry = status.data && status.data.version >= row.version ? status.data : row
  return (
    <article className="integration-item">
      <div className="integration-row">
        <h2>{row.name}</h2>
        <span className={'badge dot ' + (entry.state === 'ACTIVE' ? 'positive' : '')}>{t(entry.state)}</span>
      </div>
      <div className="integration-badges">
        <span className="badge blue">{t(row.provider)}</span>
        <span>{row.external_account}</span>
        {row.scopes.map((item) => (
          <span className="badge" key={item}>
            {t(item)}
          </span>
        ))}
      </div>
      <p className="small">
        {t('projects')} ·{' '}
        {row.project_ids.map((id) => projects.items.find((p) => p.id === id)?.key ?? t('unknown')).join(', ')}
      </p>
      {row.endpoint && (
        <p className="small">
          {t('endpoint')} · {row.endpoint}{' '}
          {blocked && entry.state === 'ACTIVE' && <strong>{t('blockedEndpoint')}</strong>}
        </p>
      )}
      <div className="integration-row">
        <span className="small muted">
          {t('lastSync')} · {entry.last_sync_at ? fmt(entry.last_sync_at) : t('never')}
        </span>
        {entry.state === 'ACTIVE' && (
          <div className="integration-buttons">
            <button
              type="button"
              className="button plain compact"
              disabled={status.isFetching}
              onClick={() => void status.refetch()}
            >
              <RefreshCw className={status.isFetching ? 'spin' : ''} size={14} aria-hidden />
              {t('status')}
            </button>
            <ChatMappings connection={entry} />
            <Revoke name={row.name} id={row.id} version={entry.version} kind="connections" />
          </div>
        )}
      </div>
      {status.isError && <Problem reason={status.error} retry={() => void status.refetch()} />}
      {entry.state === 'ACTIVE' && row.provider !== 'CONFLUENCE' && row.provider !== 'SHEETS' && (
        <details className="integration-detail">
          <summary>{t('inbound')}</summary>
          <CopyField title="url" value={new URL('/api/v1/hooks/' + row.id, location.origin).href} />
          <CopyField title="reference" value={row.id} />
        </details>
      )}
    </article>
  )
}
export function Connections() {
  const t = useText(integrationText)
  const list = useConnections()
  const [dialog, open] = useState<'new' | Issued>()
  const close = () => open(undefined)
  return (
    <>
      <div className="integration-row">
        <p className="muted">{t('connectionHint')}</p>
        {list.canConnect && (
          <button className="button primary" type="button" onClick={() => open('new')}>
            <Plus size={15} aria-hidden />
            {t('newConnection')}
          </button>
        )}
      </div>
      <ConnectionSetup list={list} />
      <ProviderManifest />
      <div className="integration-list">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <Problem reason={list.error} retry={() => void list.refetch()} />
        ) : !list.items.length ? (
          <Blank icon={Cable} title={t('none')} />
        ) : (
          list.items.map((row) => (
            <ConnectionRow
              key={row.id}
              row={row}
              blocked={
                list.canSend &&
                !!row.endpoint &&
                row.scopes.includes('send') &&
                !list.receivers.some((target) => target.id === row.id)
              }
            />
          ))
        )}
        <More list={list} />
      </div>
      {dialog === 'new'
        ? (list.canConnect || list.keepDraft) && <Connect close={close} issue={open} list={list} />
        : dialog && <IssuedSecret issued={dialog} close={close} />}
    </>
  )
}
