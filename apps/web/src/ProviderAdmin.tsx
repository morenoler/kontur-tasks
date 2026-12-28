import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Link2, Minus, Unlink, Users } from 'lucide-react'
import type { Connection } from '../../../packages/contracts/src/integrations.js'
import type { Member } from '../../../packages/contracts/src/types.js'
import type {
  AdapterManifest,
  ExternalUser,
  MappingInput,
} from '../../../packages/contracts/src/provider-actions.js'
import { useText } from './locale'
import { integrationText } from './integration-text'
import { providerText } from './provider-text'
import { Dialog, Cancel, Submit, Problem, More, requireConfirmation } from './ui'
import { useCommand, usePages, useRefreshAccess, useSite } from './work-context'
import { Loading } from './frame'
import './styles/providers.css'

const methods = [
  'authorize',
  'validate',
  'pull_page',
  'consume_event',
  'execute',
  'health',
  'revoke',
] as const
export function ProviderManifest() {
  const t = useText(providerText),
    services = useText(integrationText)
  const { key, api } = useSite()
  const [open, show] = useState(false)
  const list = useQuery({
    queryKey: [...key, '/providers'],
    queryFn: ({ signal }) => api.request<{ providers: AdapterManifest[] }>('/providers', { signal }),
    enabled: open,
  })
  return (
    <details
      className="integration-detail provider-manifest"
      onToggle={(event) => show(event.currentTarget.open)}
    >
      <summary>{t('capabilities')}</summary>
      {open &&
        (list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <Problem reason={list.error} retry={() => void list.refetch()} />
        ) : (
          <div className="provider-table" tabIndex={0} role="region" aria-label={t('capabilities')}>
            <table>
              <thead>
                <tr>
                  <th scope="col">{services('provider')}</th>
                  {methods.map((key) => (
                    <th scope="col" key={key}>
                      {t(key)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.data.providers.map((item) => (
                  <tr key={item.provider}>
                    <th scope="row">
                      {item.provider === 'SMTP' || item.provider === 'PUSH' || item.provider === 'FILES'
                        ? item.provider
                        : services(item.provider)}
                    </th>
                    {methods.map((method) => (
                      <td key={method} title={t(item[method] ? 'available' : 'unavailable')}>
                        {item[method] ? (
                          <Check size={16} color="var(--green)" aria-label={t('available')} />
                        ) : (
                          <Minus size={16} aria-label={t('unavailable')} />
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </details>
  )
}

function MappingEditor({ connection, close }: { connection: Connection; close: () => void }) {
  const t = useText(providerText)
  const path = '/connections/' + connection.id + '/mappings'
  const list = usePages<ExternalUser>(path + '?limit=100')
  const people = usePages<Member>('/members?limit=100')
  const refresh = useRefreshAccess()
  const { notify } = useSite()
  const [external, change] = useState('')
  const [user, choose] = useState('')
  const [remove, ask] = useState<ExternalUser>()
  const external_id = external.trim()
  const found = list.items.find((row) => row.external_id === external_id)
  const valid = people.items.filter(
    (row) => row.state === 'ACTIVE' && ['owner', 'admin', 'member'].includes(row.role),
  )
  const save = useCommand(async () => {
    await refresh()
    close()
    notify(t(remove ? 'removed' : 'mapped'))
  })
  return (
    <Dialog size="wide" title={t('mappings') + ' · ' + connection.name} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form"
        onKeyDownCapture={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (save.isPending) return
          if (remove)
            return save.mutate({
              path: path + '/' + remove.id,
              options: { method: 'DELETE', version: remove.version },
            })
          if (!user || !external_id) return
          const body: MappingInput = {
            external_id,
            user_id: user,
            source_revision: (found?.source_revision ?? 0) + 1,
          }
          save.mutate({ path, options: { method: 'POST', body } })
        }}
      >
        {remove ? (
          <>
            <strong className="integration-name">{remove.external_id}</strong>
            <p>{t('disconnectHint')}</p>
          </>
        ) : (
          <>
            <p className="muted small">{t('accountHint')}</p>
            <div className="grid-pair">
              <label className="field">
                {t('externalId')}
                <input
                  data-focus
                  className="control"
                  required
                  maxLength={255}
                  value={external}
                  autoComplete="off"
                  disabled={save.isPending}
                  onChange={(event) => change(event.target.value)}
                />
              </label>
              <label className="field">
                {t('member')}
                <select
                  className="control"
                  required
                  value={user}
                  disabled={save.isPending}
                  onChange={(event) => choose(event.target.value)}
                >
                  <option value="">{t('selectMember')}</option>
                  {valid.map((person) => (
                    <option key={person.user_id} value={person.user_id}>
                      {person.name} · {person.email}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {people.isError && <Problem reason={people.error} retry={() => void people.refetch()} />}
            <More list={people} />
            {list.isPending ? (
              <Loading />
            ) : list.isError ? (
              <Problem reason={list.error} retry={() => void list.refetch()} />
            ) : (
              list.items.map((item) => (
                <div className="integration-row provider-person" key={item.id}>
                  <button
                    type="button"
                    className="button plain compact"
                    title={t('update')}
                    disabled={save.isPending}
                    onClick={() => {
                      change(item.external_id)
                      choose(item.user_id)
                    }}
                  >
                    {item.external_id}
                  </button>
                  <span>{valid.find((person) => person.user_id === item.user_id)?.name ?? t('unknown')}</span>
                  <button
                    type="button"
                    className="icon-button"
                    disabled={save.isPending}
                    aria-label={t('remove') + ' · ' + item.external_id}
                    title={t('remove')}
                    onClick={() => {
                      save.reset()
                      ask(item)
                    }}
                  >
                    <Unlink size={16} aria-hidden />
                  </button>
                </div>
              ))
            )}
            <More list={list} />
          </>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel
            onClick={() => {
              if (remove) {
                ask(undefined)
                save.reset()
              } else close()
            }}
            disabled={save.isPending}
          />
          <Submit
            busy={save.isPending}
            danger={!!remove}
            icon={remove ? Unlink : Link2}
            disabled={
              !remove &&
              (!external_id ||
                !user ||
                found?.user_id === user ||
                !list.isSuccess ||
                !valid.some((p) => p.user_id === user))
            }
          >
            {t(remove ? 'remove' : found ? 'update' : 'assign')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
export function ChatMappings({ connection }: { connection: Connection }) {
  const t = useText(providerText)
  const [open, show] = useState(false)
  if (connection.provider !== 'SLACK' && connection.provider !== 'TEAMS') return null
  return (
    <>
      <button className="button plain compact" type="button" onClick={() => show(true)}>
        <Users size={15} aria-hidden />
        {t('mappings')}
      </button>
      {open && <MappingEditor connection={connection} close={() => show(false)} />}
    </>
  )
}
