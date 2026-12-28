import { useState } from 'react'
import { Check, KeyRound, Plug2 } from 'lucide-react'
import { blockerReportManifest } from '../../../packages/contracts/src/integration-options.js'
import { ConnectionSetup, useConnections } from './ConnectionSetup'
import type { Extension } from '../../../packages/contracts/src/integrations.js'
import { Dialog, Cancel, More, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useInvalidate, useSite } from './work-context'
import { useText } from './locale'
import { integrationText } from './integration-text'
import { IssuedSecret, CopyField, Revoke, type Issued } from './IntegrationShared'
import { CreateToken } from './Tokens'
import { Loading } from './frame'

const manifest = blockerReportManifest
function Permissions() {
  const t = useText(integrationText)
  return (
    <div className="integration-badges">
      <strong>
        {manifest.provider} · {manifest.version}
      </strong>
      <span className="badge">API {manifest.api_versions.join(', ')}</span>
      {manifest.points.map((point) => (
        <span className="badge" key={point}>
          {point}
        </span>
      ))}
      <span className="badge">{manifest.scopes.join(', ')}</span>
      <span className="small">
        {t('issue.created')} · {t('issue.updated')} · {t('issue.transitioned')}
      </span>
    </div>
  )
}
export function BlockerReport({ active }: { active?: Extension }) {
  const t = useText(integrationText)
  const { session, notify } = useSite()
  const invalidate = useInvalidate()
  const list = useConnections()
  const candidates = list.receivers.filter(
    (row) => row.provider === 'WEBHOOK' && row.scopes.includes('read') && row.owner_id === session.user.id,
  )
  const [dialog, open] = useState<'install' | 'key' | Issued>()
  const [id, select] = useState(''),
    [agreed, confirm] = useState(false)
  const target = candidates.find((row) => row.id === (active?.connection_id ?? id))
  const save = useCommand<Extension>(async () => {
    await invalidate('/extensions', '/webhooks', '/issues/', '/audit')
    notify(t('installed'))
    close()
  })
  function close() {
    open(undefined)
    select('')
    confirm(false)
    save.reset()
  }
  return (
    <article className="integration-item">
      <div className="integration-row">
        <h2>{t('commandReport')}</h2>
        {active && <span className="badge positive dot">{t('ACTIVE')}</span>}
      </div>
      <p>{t('reportHint')}</p>
      <Permissions />
      <ConnectionSetup list={list} />
      {list.isError && <Problem reason={list.error} retry={() => void list.refetch()} />}
      {active ? (
        <>
          <CopyField title="reference" value={active.id} />
          {target && (
            <p className="small muted">
              {t('reportReceiver')} · {target.name} · {target.endpoint}
            </p>
          )}
          <div className="integration-buttons">
            {target && (
              <button className="button compact" type="button" onClick={() => open('key')}>
                <KeyRound aria-hidden size={15} />
                {t('reportToken')}
              </button>
            )}
            <Revoke name={t('commandReport')} kind="extensions" id={active.id} version={active.version} />
          </div>
          <More list={list} />
        </>
      ) : (
        list.canSend && (
          <div className="integration-buttons">
            <button type="button" className="button" onClick={() => open('install')}>
              <Plug2 aria-hidden size={16} />
              {t('bindReport')}
            </button>
          </div>
        )
      )}
      {dialog === 'install' && (list.canSend || list.keepDraft) && (
        <Dialog title={t('manifest')} onClose={close} busy={save.isPending}>
          <form
            className="dialog-form"
            onKeyDownCapture={requireConfirmation}
            onSubmit={(event) => {
              event.preventDefault()
              if (agreed && target && !save.isPending)
                save.mutate({
                  path: '/extensions',
                  options: { method: 'POST', body: { manifest, connection_id: target.id, confirmed: true } },
                })
            }}
          >
            <h3>
              {t('commandReport')} · {manifest.id}
            </h3>
            <Permissions />
            {list.isPending ? (
              <Loading />
            ) : list.isError ? (
              <Problem reason={list.error} retry={() => void list.refetch()} />
            ) : !candidates.length ? (
              <p className="note warning">{t('reportRequirement')}</p>
            ) : (
              <label className="field">
                {t('reportReceiver')}
                <select
                  data-focus
                  required
                  value={id}
                  className="control"
                  disabled={save.isPending}
                  onChange={(event) => {
                    select(event.target.value)
                    confirm(false)
                  }}
                >
                  <option value="">—</option>
                  {candidates.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name} · {row.endpoint}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <More list={list} />
            {target && (
              <p className="small muted">
                {target.name} · {target.endpoint}
              </p>
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={agreed}
                required
                disabled={!target || save.isPending}
                onChange={(event) => confirm(event.target.checked)}
              />
              {t('reportAgree')}
            </label>
            {save.isError && <Problem reason={save.error} />}
            <footer className="dialog-actions">
              <Cancel onClick={close} disabled={save.isPending} />
              <Submit busy={save.isPending} disabled={!agreed || !target} icon={Check}>
                {t('bindReport')}
              </Submit>
            </footer>
          </form>
        </Dialog>
      )}
      {dialog === 'key' && active && <CreateToken extension={active.id} close={close} issued={open} />}
      {typeof dialog === 'object' && <IssuedSecret issued={dialog} close={close} />}
    </article>
  )
}
