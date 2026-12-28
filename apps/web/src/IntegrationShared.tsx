import { Check, Copy, Eye, EyeOff, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { common, useLocale, useText } from './locale'
import { integrationText } from './integration-text'
import { formatDate } from './projects'
import { Cancel, Dialog, Problem, Submit } from './ui'
import { useCommand, useInvalidate, useRefreshAccess, useSite } from './work-context'
import { toggle } from './integration-model'
import './styles/integrations.css'

type Selection = keyof typeof integrationText
export function Checks<T extends Selection>({
  title,
  items,
  value,
  set,
}: {
  title: Selection
  items: readonly T[]
  value: T[]
  set: (v: T[]) => void
}) {
  const t = useText(integrationText)
  return (
    <fieldset className="integration-checks">
      <legend>{t(title)}</legend>
      {items.map((item) => (
        <label key={item}>
          <input
            type="checkbox"
            checked={value.includes(item)}
            onChange={(event) => set(toggle(value, item, event.target.checked))}
          />
          {t(item)}
        </label>
      ))}
    </fieldset>
  )
}
export function useTime() {
  const { locale } = useLocale(),
    {
      session: { user },
    } = useSite()
  return (time: string) => formatDate(time, locale, user.timezone, true)
}
export function CopyField({
  title,
  value,
  sensitive = false,
}: {
  title: Selection
  value: string
  sensitive?: boolean
}) {
  const t = useText(integrationText)
  const input = useRef<HTMLInputElement>(null)
  const [visible, reveal] = useState(false)
  const [result, respond] = useState<'manualCopy' | 'copied'>()
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      respond('copied')
    } catch {
      respond('manualCopy')
      input.current?.select()
    }
  }
  return (
    <div className="integration-copy">
      <label className="field">
        {t(title)}
        <input
          className="control"
          ref={input}
          readOnly
          type={sensitive && !visible ? 'password' : 'text'}
          value={value}
          onFocus={(e) => e.target.select()}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      {sensitive && (
        <button
          type="button"
          className="icon-button"
          aria-label={t(visible ? 'hide' : 'show')}
          title={t(visible ? 'hide' : 'show')}
          onClick={() => reveal(!visible)}
        >
          {visible ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
        </button>
      )}
      <button
        type="button"
        className="icon-button"
        title={t('copyLabel')}
        aria-label={t('copyLabel') + ' · ' + t(title)}
        onClick={() => void copy()}
      >
        {result === 'copied' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
      </button>
      {result && (
        <div className="small" role="status">
          {t(result)}
        </div>
      )}
    </div>
  )
}
export type Issued = { name: string; value?: string; connection_id?: string; incomingUrl?: string }
export function IssuedSecret({ issued, close }: { issued: Issued; close: () => void }) {
  const t = useText(integrationText),
    base = useText(common)
  const [confirmed, acknowledge] = useState(false)
  const [warn, confirm] = useState(false)
  const dismiss = () => {
    if (!issued.value || confirmed) close()
    else confirm(true)
  }
  return (
    <Dialog title={t('secretHeading')} onClose={dismiss}>
      <div className="dialog-form">
        <strong className="integration-name">{issued.name}</strong>
        {issued.incomingUrl && <CopyField title="inbound" value={issued.incomingUrl} />}
        {issued.connection_id && (
          <CopyField
            title="inbound"
            value={new URL('/api/v1/hooks/' + issued.connection_id, location.origin).href}
          />
        )}
        {issued.value ? (
          <>
            <p className="small">{t('onlyOnce')}</p>
            <CopyField
              title={issued.connection_id || issued.incomingUrl ? 'signingSecret' : 'token'}
              value={issued.value}
              sensitive
            />
            <label className="check">
              <input
                type="checkbox"
                checked={confirmed}
                required
                onChange={(e) => acknowledge(e.target.checked)}
              />
              {t('savedSecret')}
            </label>
            {warn && !confirmed && (
              <p role="alert" className="field-error">
                {t('onlyOnce')}
              </p>
            )}
          </>
        ) : (
          <p role="alert" className="note warning">
            {t('secretLost')}
          </p>
        )}
        <footer className="dialog-actions">
          <button
            type="button"
            className="button primary"
            disabled={!!issued.value && !confirmed}
            onClick={dismiss}
          >
            {base('close')}
          </button>
        </footer>
      </div>
    </Dialog>
  )
}
const actions = {
  tokens: ['revokeToken', 'revokeHint', 'revokedToken'],
  connections: ['disconnect', 'disconnectHint', 'disconnected'],
  webhooks: ['webhookDisable', 'webhookStop', 'webhookRemoved'],
  extensions: ['uninstall', 'uninstallHint', 'uninstalled'],
} as const
export function Revoke({
  name,
  kind,
  id,
  version,
  linked = false,
}: {
  linked?: boolean
  name: string
  kind: keyof typeof actions
  id: string
  version: number
}) {
  const t = useText(integrationText)
  const [title, hint, result] = actions[kind]
  const [open, show] = useState(false)
  const { notify } = useSite()
  const refresh = useRefreshAccess()
  const invalidate = useInvalidate()
  const path = '/' + kind
  const stop = useCommand<void>(async () => {
    if (linked || kind === 'extensions' || kind === 'connections') await refresh()
    else await invalidate(path)
    show(false)
    notify(t(result))
  })
  const close = () => {
    show(false)
    stop.reset()
  }
  return (
    <>
      <button className="button compact" type="button" onClick={() => show(true)}>
        {t(title)}
      </button>
      {open && (
        <Dialog title={t(title)} size="small" onClose={close} busy={stop.isPending}>
          <form
            className="dialog-form"
            onSubmit={(e) => {
              e.preventDefault()
              stop.mutate({ path: path + '/' + id, options: { method: 'DELETE', version } })
            }}
          >
            <strong className="integration-name">{name}</strong>
            <p>{t(hint)}</p>
            {linked && <p className="note warning">{t('reportSubscription')}</p>}
            <p className="small muted">{t('onlyOne')}</p>
            {stop.isError && <Problem reason={stop.error} />}
            <footer className="dialog-actions">
              <Cancel onClick={close} disabled={stop.isPending} />
              <Submit busy={stop.isPending} danger icon={Trash2}>
                {t(title)}
              </Submit>
            </footer>
          </form>
        </Dialog>
      )}
    </>
  )
}
