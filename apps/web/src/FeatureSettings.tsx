import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { FeatureGate } from './features'
import { directoryText } from './directory-text'
import { Check, Gauge, RefreshCw, ShieldCheck } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import {
  moduleCodes,
  sandboxBlocked,
  presets,
  resources,
  type Resource,
} from '../../../packages/contracts/src/feature-options.js'
import type { ProfileSettings, ProfileInput } from '../../../packages/contracts/src/features.js'
import {
  disabledBy,
  limitInput,
  profileBody,
  profileForm,
  usagePercent,
  type ProfileForm,
} from './feature-model'
import { featureText } from './feature-text'
import { Loading } from './frame'
import { failure } from './identity'
import { useLocale, useText, useTitle } from './locale'
import { canManageTeam } from './organization'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useRefreshAccess, useSite } from './work-context'
import './styles/features.css'

const endpoint = '/organization/features'
const profiles = ['CORE', 'TEAM', 'SCALE', 'CUSTOM'] as const
function formatUsage(key: Resource, n: number, locale: string) {
  if (key !== 'STORAGE_BYTES' || n < 1024) return n.toLocaleString(locale)
  const exp = Math.min(5, Math.floor(Math.log(n) / Math.log(1024)))
  const unit = (
    locale === 'ru' ? ['Б', 'КиБ', 'МиБ', 'ГиБ', 'ТиБ', 'ПиБ'] : ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  )[exp]
  return (n / 1024 ** exp).toLocaleString(locale, { maximumFractionDigits: 2 }) + ' ' + unit
}

function Limit({
  name,
  active,
  used,
  value,
  update,
}: {
  name: Resource
  active: boolean
  used: number
  value: string
  update: (v: string) => void
}) {
  const t = useText(featureText)
  const { locale } = useLocale()
  const max = limitInput(value)
  const percent = usagePercent(used, max ?? null)
  const reached = max != null && used >= max
  return (
    <div className={'feature-meter' + (reached ? ' at-limit' : '')}>
      <label className="field">
        {t(name)}
        <input
          type="text"
          inputMode="numeric"
          className="control"
          disabled={!active}
          maxLength={24}
          placeholder={t('unlimited')}
          value={value}
          onChange={(e) => update(e.target.value)}
          aria-invalid={max === undefined}
          aria-describedby={'usage-' + name}
        />
      </label>
      <div id={'usage-' + name} className="meter-detail">
        {max === undefined ? (
          <span className="field-error" role="alert">
            {t('invalid')}
          </span>
        ) : (
          <>
            <div className="small muted">
              {t('usage')} · {formatUsage(name, used, locale)} /{' '}
              {max === null ? t('unlimited') : formatUsage(name, max, locale)}
            </div>
            {percent !== null && (
              <progress value={percent} max={100} aria-label={t(name) + ' · ' + t('usage')} />
            )}
            {reached && <strong className="small">{t(used > max! ? 'exceeded' : 'reached')}</strong>}
          </>
        )}
      </div>
    </div>
  )
}
function Review({
  before,
  after,
  close,
  pending,
  submit,
  reason,
}: {
  before: ProfileSettings
  after: ProfileForm
  close: () => void
  pending: boolean
  submit: () => void
  reason: unknown
}) {
  const t = useText(featureText)
  const { locale } = useLocale()
  const removed = disabledBy(before.modules, after.modules)
  const added = disabledBy(after.modules, before.modules)
  const changed = resources.filter((k) => before.limits[k] !== limitInput(after.limits[k]))
  const format = (k: Resource, n: number | null | undefined) =>
    n == null ? t('unlimited') : k === 'STORAGE_BYTES' ? n.toLocaleString(locale) : formatUsage(k, n, locale)
  const stale = failure(reason).status === 412
  return (
    <Dialog title={t('review')} onClose={close} busy={pending}>
      <form
        className="dialog-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (!pending && !stale) submit()
        }}
      >
        <strong>
          {before.profile} → {after.profile}
        </strong>
        {!!removed.length && (
          <div className="note warning feature-impact">
            <strong>{t('removed')}</strong>
            <p>{removed.map(t).join(', ')}</p>
          </div>
        )}
        {!!added.length && (
          <div className="note feature-impact">
            <strong>{t('added')}</strong>
            <p>{added.map(t).join(', ')}</p>
          </div>
        )}
        {!!changed.length && (
          <dl className="feature-changes">
            {changed.map((k) => (
              <div key={k}>
                <dt>{t(k)}</dt>
                <dd>
                  {format(k, before.limits[k])} → <strong>{format(k, limitInput(after.limits[k]))}</strong>
                </dd>
              </div>
            ))}
          </dl>
        )}
        <p className="small muted">{t('summary')}</p>
        {!!reason && <Problem reason={reason}>{stale ? t('stale') : undefined}</Problem>}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={pending} />
          <Submit busy={pending} icon={Check} disabled={stale}>
            {t('apply')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
function Settings({
  data,
  refresh,
  busy,
}: {
  data: ProfileSettings
  refresh: () => Promise<ProfileSettings | undefined>
  busy: boolean
}) {
  const t = useText(featureText)
  const { notify, tenant, path } = useSite()
  const directory = useText(directoryText)
  const sync = useRefreshAccess()
  const [initial, setInitial] = useState(data)
  const [draft, set] = useState(() => profileForm(data))
  const [custom, remember] = useState<ProfileForm | undefined>()
  const [confirm, review] = useState<ProfileInput>()
  const update = useCommand<ProfileSettings>(async (next) => {
    review(undefined)
    setInitial(next)
    set(profileForm(next))
    remember(undefined)
    await sync()
    notify(t('saved'))
  })
  const stale = initial.version !== data.version || failure(update.error).status === 412
  const editable = draft.profile === 'CUSTOM'
  const body = profileBody(draft)
  const changed =
    draft.profile !== initial.profile ||
    moduleCodes.some((key) => initial.modules.includes(key) !== draft.modules.includes(key)) ||
    resources.some((k) => initial.limits[k] !== limitInput(draft.limits[k]))
  const ready = !!body && changed && !stale && !busy && !update.isPending
  function choose(profile: ProfileForm['profile']) {
    if (profile === draft.profile) return
    if (editable) remember(draft)
    if (profile === 'CUSTOM') set(custom ?? { ...draft, profile })
    else set(profileForm({ ...presets[profile], profile, sandbox: data.sandbox }))
  }
  function reset(next = data) {
    update.reset()
    remember(undefined)
    setInitial(next)
    set(profileForm(next))
    review(undefined)
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (ready) {
      update.reset()
      review(body)
    }
  }
  return (
    <section className="page feature-page">
      <header className="page-head">
        <div>
          <h1>{t('name')}</h1>
          <p className="small muted">
            {tenant.name} · {t('current')} · {data.profile}
          </p>
        </div>
        <div className="feature-links">
          <FeatureGate module="IDENTITY">
            <Link to={path('/admin/directory')} className="button">
              {directory('title')}
            </Link>
          </FeatureGate>
          <FeatureGate module="SANDBOX">
            <Link to={path('/admin/sandbox')} className="button">
              {t('sandboxName')}
            </Link>
          </FeatureGate>
          <button
            type="button"
            className="button"
            onClick={() => void refresh()}
            disabled={busy || update.isPending}
          >
            <RefreshCw size={16} aria-hidden className={busy ? 'spin' : ''} />
            {t('refresh')}
          </button>
        </div>
      </header>
      {data.sandbox && <p className="note warning">{t('sandboxInfo')}</p>}
      <form onSubmit={submit} className="feature-form" onKeyDown={requireConfirmation}>
        <fieldset className="feature-profiles">
          <legend>{t('profile')}</legend>
          <p className="muted small">{t('choose')}</p>
          <div>
            {profiles.map((name) => (
              <label key={name}>
                <input
                  type="radio"
                  name="profile"
                  value={name}
                  checked={draft.profile === name}
                  onChange={() => choose(name)}
                />
                <strong>{name}</strong>
                <span>{t(name)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="feature-columns">
          <fieldset>
            <legend>
              <ShieldCheck size={18} aria-hidden />
              {t('modules')}
            </legend>
            {!editable && <p className="small muted">{t('modulesHint')}</p>}
            <div className="feature-list">
              {moduleCodes.map((key) => {
                const on = draft.modules.includes(key)
                return (
                  <label className={on ? 'module-on' : ''} key={key}>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!editable || (data.sandbox && sandboxBlocked.has(key))}
                      onChange={(e) =>
                        set({
                          ...draft,
                          modules: e.target.checked
                            ? [...draft.modules, key]
                            : draft.modules.filter((m) => m !== key),
                        })
                      }
                    />
                    <span>{t(key)}</span>
                    <span aria-hidden>{t(on ? 'enabled' : 'disabled')}</span>
                  </label>
                )
              })}
            </div>
          </fieldset>
          <fieldset>
            <legend>
              <Gauge size={18} aria-hidden />
              {t('limits')}
            </legend>
            <p className="small muted">{t('limitsHint')}</p>
            {resources.map((k) => (
              <Limit
                key={k}
                name={k}
                active={editable}
                used={data.usage[k]}
                value={draft.limits[k]}
                update={(v) => set({ ...draft, limits: { ...draft.limits, [k]: v } })}
              />
            ))}
          </fieldset>
        </div>
        {stale && (
          <div className="note warning" role="alert">
            <p>{t('stale')}</p>
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={async () => {
                const next = await refresh()
                if (next) reset(next)
              }}
            >
              {t('reload')}
            </button>
          </div>
        )}
        <div className="feature-actions">
          <button
            className="button plain"
            disabled={!changed || update.isPending}
            type="button"
            onClick={() => reset()}
          >
            {t('reset')}
          </button>
          <Submit busy={update.isPending} disabled={!ready}>
            {t('check')}
          </Submit>
        </div>
      </form>
      {confirm && (
        <Review
          before={initial}
          after={draft}
          pending={update.isPending}
          close={() => review(undefined)}
          reason={stale ? { status: 412 } : update.error}
          submit={() =>
            update.mutate({
              path: endpoint,
              options: { method: 'PUT', version: initial.version, body: confirm },
            })
          }
        />
      )}
    </section>
  )
}

export default function FeatureSettings() {
  const { api, key, tenant } = useSite()
  const t = useText(featureText)
  const allowed = canManageTeam(tenant.role)
  useTitle(t('name'))
  const query = useQuery({
    queryKey: [...key, endpoint],
    enabled: allowed,
    gcTime: 0,
    queryFn: ({ signal }) => api.request<ProfileSettings>(endpoint, { signal }),
  })
  if (!allowed) return <Problem reason={{ status: 403 }} />
  if (query.isError) return <Problem reason={query.error} retry={() => void query.refetch()} />
  if (!query.data) return <Loading />
  return (
    <Settings
      data={query.data}
      busy={query.isFetching}
      refresh={async () => {
        const next = await query.refetch()
        return next.isSuccess ? next.data : undefined
      }}
    />
  )
}
