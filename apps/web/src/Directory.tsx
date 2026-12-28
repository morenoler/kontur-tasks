import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowLeft, Check, Copy, KeyRound, Plus, UsersRound, Users } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  directoryScopes,
  type DirectoryInfo,
  type DirectoryKey,
  type DirectoryScope,
} from '../../../packages/contracts/src/federation'
import { directoryText } from './directory-text'
import { useLocale, useText, useTitle } from './locale'
import { useSite } from './work-context'
import { Blank, Dialog, Cancel, Submit, Problem } from './ui'
import { Loading } from './frame'
import './styles/directory.css'

function CopyValue({ label, value }: { label: string; value: string }) {
  const t = useText(directoryText)
  const [state, set] = useState<'ready' | 'ok' | 'failed'>('ready')
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      set('ok')
    } catch {
      set('failed')
    }
  }
  return (
    <div className="scim-value">
      <label className="field">
        {label}
        <input
          className="input"
          readOnly
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <button type="button" className="button" onClick={() => void copy()}>
        {state === 'ok' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
        {t(state === 'ok' ? 'copied' : 'copy')}
      </button>
      {state === 'failed' && (
        <p role="status" className="small">
          {t('manualCopy')}
        </p>
      )}
    </div>
  )
}
type Actions = { close: () => void; changed: () => void }
function IssueKey({ close, changed }: Actions) {
  const t = useText(directoryText)
  const { api } = useSite()
  const [name, setName] = useState('')
  const [days, setDays] = useState('90')
  const [scopes, choose] = useState<DirectoryScope[]>([])
  const [issued, setIssued] = useState<string>()
  const create = useMutation({
    mutationFn: async () => {
      const result = await api.request<DirectoryKey>('/directory/tokens', {
        method: 'POST',
        body: { name: name.trim(), expires_in_days: Number(days), scopes },
      })
      setIssued(result.token ?? '')
    },
    gcTime: 0,
    retry: false,
    onSuccess: changed,
  })
  if (issued !== undefined)
    return (
      <Dialog title={t('issued')} onClose={close}>
        <div className="dialog-form">
          <p>{t(issued ? 'once' : 'retry')}</p>
          {issued && <CopyValue value={issued} label={t('key')} />}
          <footer className="dialog-actions">
            <button type="button" className="button primary" onClick={close}>
              {t('close')}
            </button>
          </footer>
        </div>
      </Dialog>
    )
  return (
    <Dialog title={t('newKey')} onClose={close} busy={create.isPending}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!create.isPending && scopes.length && name.trim()) create.mutate()
        }}
      >
        <label className="field">
          {t('name')}
          <input
            className="input"
            autoFocus
            maxLength={120}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          {t('duration')}
          <input
            type="number"
            className="input"
            required
            min={1}
            max={365}
            value={days}
            onChange={(e) => setDays(e.target.value)}
          />
        </label>
        <fieldset className="scim-grants">
          <legend>{t('access')}</legend>
          {directoryScopes.map((scope) => (
            <label key={scope}>
              <input
                type="checkbox"
                checked={scopes.includes(scope)}
                onChange={(e) =>
                  choose(e.target.checked ? [...scopes, scope] : scopes.filter((s) => s !== scope))
                }
              />
              {t(scope)}
            </label>
          ))}
        </fieldset>
        <p className="small muted">{t('minimal')}</p>
        {create.isError && <Problem reason={create.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={create.isPending} />
          <Submit busy={create.isPending} disabled={!name.trim() || !scopes.length} icon={KeyRound}>
            {t('newKey')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
function Revoke({ row, close, changed }: Actions & { row: DirectoryKey }) {
  const { api } = useSite()
  const t = useText(directoryText)
  const revoke = useMutation({
    mutationFn: () => api.request('/directory/tokens/' + row.id, { method: 'DELETE', version: row.version }),
    onSuccess: () => {
      close()
      changed()
    },
    retry: false,
  })
  return (
    <Dialog title={t('revoke')} onClose={close} busy={revoke.isPending} size="small">
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!revoke.isPending) revoke.mutate()
        }}
      >
        <strong className="scim-name">{row.name}</strong>
        <p>{t('confirm')}</p>
        {revoke.isError && <Problem reason={revoke.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={revoke.isPending} />
          <Submit danger busy={revoke.isPending}>
            {t('revoke')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
export default function Directory() {
  const { tenant, key, api, path } = useSite()
  const { locale } = useLocale()
  const t = useText(directoryText)
  useTitle(t('title'))
  const [creating, create] = useState(false)
  const [selection, select] = useState<DirectoryKey>()
  const allowed = tenant.role === 'admin' || tenant.role === 'owner'
  const query = useQuery({
    queryKey: [...key, 'directory'],
    queryFn: ({ signal }) => api.request<DirectoryInfo>('/directory', { signal }),
    enabled: allowed,
  })
  const data = query.data
  const changed = () => void query.refetch()
  if (!allowed) return <Problem reason={{ status: 403 }} />
  return (
    <section className="page scim-page">
      <Link className="scim-back" to={path('/profile')}>
        <ArrowLeft size={16} aria-hidden />
        {t('profile')}
      </Link>
      <header className="page-head">
        <h1>{t('title')}</h1>
        {data?.configured && (
          <button type="button" className="button primary" onClick={() => create(true)}>
            <Plus size={16} aria-hidden />
            {t('newKey')}
          </button>
        )}
      </header>
      <p className="muted">{t('intro')}</p>
      {query.isPending ? (
        <Loading />
      ) : query.isError ? (
        <Problem reason={query.error} retry={changed} />
      ) : (
        data && (
          <>
            <div className="scim-summary">
              <div>
                <Users size={20} aria-hidden />
                <span>{t('users')}</span>
                <strong>{data.users}</strong>
              </div>
              <div>
                <UsersRound size={20} aria-hidden />
                <span>{t('groups')}</span>
                <strong>{data.groups}</strong>
              </div>
            </div>
            {data.base_url ? (
              <section className="scim-box">
                <CopyValue label={t('base')} value={data.base_url} />
                <h3>{t('domains')}</h3>
                <div className="actions">
                  {data.domains.map((value) => (
                    <span className="badge" key={value}>
                      {value}
                    </span>
                  ))}
                </div>
              </section>
            ) : (
              <p className="note">{t('disabled')}</p>
            )}
            <h2>{t('keys')}</h2>
            {!data.tokens.length && <Blank title={t('noKeys')} icon={KeyRound} />}
            {data.tokens.map((row) => {
              const status = row.revoked_at
                ? 'revoked'
                : Date.parse(row.expires_at) <= Date.now()
                  ? 'expired'
                  : 'active'
              return (
                <article className="scim-box scim-entry" key={row.id} aria-label={row.name}>
                  <div>
                    <div className="actions">
                      <h3 className="scim-name">{row.name}</h3>
                      <span className="badge">{t(status)}</span>
                    </div>
                    <p className="small muted">{row.scopes.map((scope) => t(scope)).join(' · ')}</p>
                    <p className="small">
                      {t('expire')}{' '}
                      <time dateTime={row.expires_at}>{new Date(row.expires_at).toLocaleString(locale)}</time>
                    </p>
                  </div>
                  {status === 'active' && (
                    <button type="button" className="button" onClick={() => select(row)}>
                      {t('revoke')}
                    </button>
                  )}
                </article>
              )
            })}
          </>
        )
      )}
      {creating && <IssueKey close={() => create(false)} changed={changed} />}
      {selection && <Revoke row={selection} close={() => select(undefined)} changed={changed} />}
    </section>
  )
}
