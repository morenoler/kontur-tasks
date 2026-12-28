import { ChevronLeft, KeyRound, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { tokenScopes } from '../../../packages/contracts/src/integration-options.js'
import type { Token, TokenInput } from '../../../packages/contracts/src/integrations.js'
import { useFeature } from './features'
import { Loading } from './frame'
import { expiry, tokenStatus } from './integration-model'
import { integrationText } from './integration-text'
import { Checks, IssuedSecret, Revoke, useTime, type Issued } from './IntegrationShared'
import { useText, useTitle } from './locale'
import { teamText } from './team-text'
import { Blank, Cancel, Dialog, More, Problem, Submit } from './ui'
import { addDays, localDay } from './view-dates'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
export function CreateToken({
  issued,
  close,
  extension,
  source,
}: {
  issued: (value: Issued) => void
  close: () => void
  extension?: string
  source?: { id: string; name: string }
}) {
  const t = useText(integrationText)
  const {
    session: { user },
  } = useSite()
  const invalidate = useInvalidate()
  const deploy = useFeature('SERVICE')
  const today = localDay(user.timezone)
  const [name, rename] = useState(source?.name ?? (extension ? t('commandReport') : ''))
  const [day, changeDay] = useState(() => addDays(today, 29))
  const [scopes, choose] = useState<TokenInput['scopes']>([source ? 'assets' : 'read'])
  const expires_at = expiry(day, user.timezone)
  const valid = expires_at && day >= today
  const enabled = valid && name.trim() && scopes.length > 0
  const create = useCommand<Token & { token?: string }>((result) => {
    issued({ name: result.name, value: result.token })
    void invalidate('/tokens')
  })
  return (
    <Dialog
      title={t(source ? 'assetToken' : extension ? 'reportToken' : 'newToken')}
      onClose={close}
      busy={create.isPending}
    >
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!enabled || !expires_at || create.isPending) return
          const body: TokenInput = {
            name: name.trim(),
            scopes,
            expires_at,
            extension_id: extension,
            asset_source_id: source?.id,
          }
          create.mutate({ path: '/tokens', options: { method: 'POST', body } })
        }}
      >
        <label className="field">
          {t('tokenName')}
          <input
            className="control"
            data-focus
            required
            maxLength={120}
            autoComplete="off"
            value={name}
            onChange={(e) => rename(e.target.value)}
          />
        </label>
        <label className="field">
          {t('tokenExpiry')} · {user.timezone}
          <input
            className="control"
            type="date"
            required
            min={today}
            value={day}
            onChange={(e) => changeDay(e.target.value)}
            aria-invalid={!valid}
          />
          {!valid && (
            <span className="field-error" role="alert">
              {t('invalidExpiry')}
            </span>
          )}
        </label>
        {source ? (
          <>
            <strong>{source.name}</strong>
            <p className="small muted">{t('assetAccess')}</p>
          </>
        ) : extension ? (
          <p className="small muted">{t('reportAccess')}</p>
        ) : (
          <Checks
            title="permissions"
            items={tokenScopes.filter((item) => item !== 'assets' && (item !== 'deploy' || deploy))}
            value={scopes}
            set={choose}
          />
        )}
        {create.isError && <Problem reason={create.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={create.isPending} />
          <Submit busy={create.isPending} disabled={!enabled} icon={KeyRound}>
            {t(extension ? 'reportToken' : 'newToken')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
export default function Tokens() {
  const t = useText(integrationText),
    team = useText(teamText),
    fmt = useTime()
  const assets = useFeature('ASSETS')
  const { path } = useSite()
  const [dialog, open] = useState<'create' | Issued>()
  const rows = usePages<Token>('/tokens?limit=50')
  useTitle(t('tokens'))
  const close = () => open(undefined)
  return (
    <section className="page integration-page">
      <Link className="text-action integration-back" to={path('/profile')}>
        <ChevronLeft size={16} aria-hidden />
        {team('profile')}
      </Link>
      <header className="page-head">
        <h1>{t('tokens')}</h1>
        <button type="button" className="button primary" onClick={() => open('create')}>
          <Plus size={16} aria-hidden />
          {t('newToken')}
        </button>
      </header>
      <p className="muted">
        {t('tokensHint')} {assets && t('assetKeysHint')}
      </p>
      <div className="integration-list">
        {rows.isPending ? (
          <Loading />
        ) : rows.isError ? (
          <Problem reason={rows.error} retry={() => void rows.refetch()} />
        ) : !rows.items.length ? (
          <Blank icon={KeyRound} title={t('zeroTokens')} />
        ) : (
          rows.items.map((row) => {
            const state = tokenStatus(row)
            return (
              <article className="integration-item" key={row.id}>
                <div className="integration-row">
                  <h2>{row.name}</h2>
                  <span className={'badge dot ' + (state === 'active' ? 'positive' : '')}>{t(state)}</span>
                </div>
                <div className="integration-badges">
                  {row.asset_source_id && (
                    <span className="badge blue">
                      {t('assetToken')} · {row.asset_source_id.slice(0, 8)}
                    </span>
                  )}
                  {row.extension_id && <span className="badge blue">{t('reportKey')}</span>}
                  {row.scopes.map((item) => (
                    <span className="badge" key={item}>
                      {t(item)}
                    </span>
                  ))}
                </div>
                <div className="integration-row">
                  <span className="small muted">
                    {t('created')} · {fmt(row.created_at)} · {t('expires')} · {fmt(row.expires_at)}
                  </span>
                  {state === 'active' && (
                    <Revoke name={row.name} id={row.id} version={row.version} kind="tokens" />
                  )}
                </div>
              </article>
            )
          })
        )}
        <More list={rows} />
      </div>
      {dialog === 'create' ? (
        <CreateToken issued={open} close={close} />
      ) : (
        dialog && <IssuedSecret issued={dialog} close={close} />
      )}
    </section>
  )
}
