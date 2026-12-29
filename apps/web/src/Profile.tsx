import { CompanyProfile } from './CompanySignIn'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Building2, Check, ChevronRight, CircleAlert, LogOut, Pencil } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { sessionQuery } from './api'
import { tenantUrl } from './identity'
import { common, useText, useTitle, type Locale } from './locale'
import { canLeaveOrganization, errorKey, knownTimezone } from './organization'
import { useIdentity } from './session'
import { integrationText } from './integration-text'
import { teamText } from './team-text'
import { Avatar, Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useSite } from './work-context'
import { FeatureGate } from './features'
import { PushSettings } from './PushSettings'
import { PersonalPreferences } from './NavigationSettings'

function EditProfile({ close }: { close: () => void }) {
  const { api, session: { user }, notify } = useSite()
  const t = useText(teamText)
  const base = useText(common)
  const { refresh } = useIdentity()
  const [initial] = useState(user)
  const [name, setName] = useState(user.name)
  const [timezone, setTimezone] = useState(user.timezone)
  const [locale, setLocale] = useState(user.locale)
  const [checked, setChecked] = useState(false)
  const zones = useMemo(() => Array.from(new Set(['UTC', initial.timezone, ...Intl.supportedValuesOf('timeZone')])), [initial])
  const mutation = useMutation({
    mutationFn: async () => {
      const changes: Partial<{ name: string; timezone: string; locale: Locale }> = {}
      if (user.name !== name.trim()) changes.name = name.trim()
      if (user.timezone !== timezone.trim()) changes.timezone = timezone.trim()
      if (user.locale !== locale) changes.locale = locale
      await api.updateProfile(changes)
      await refresh(true)
    },
    onSuccess: () => { close(); notify(t('profileSaved')) },
    onError: (reason) => { if (errorKey(reason) === 'stale') void refresh() },
    gcTime: 0,
  })
  const stale = user.version !== initial.version || errorKey(mutation.error) === 'stale'
  const changed = user.name !== name.trim() || user.timezone !== timezone.trim() || user.locale !== locale
  const validZone = knownTimezone(timezone.trim())

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setChecked(true)
    if (!name.trim() || !validZone) {
      const field = event.currentTarget.elements.namedItem(!name.trim() ? 'name' : 'timezone')
      if (field instanceof HTMLElement) field.focus()
      return
    }
    if (changed && !mutation.isPending) mutation.mutate()
  }
  return <Dialog title={t('profileEdit')} onClose={close} busy={mutation.isPending}>
    <form className="dialog-form" onSubmit={submit} noValidate
      onKeyDownCapture={stale ? requireConfirmation : undefined}>
      {stale && <>
        <Problem reason={{ status: 412 }} />
        <div className="bordered small">
          <div className="muted">{t('staleCurrent')}</div>
          <strong>{user.name} · {user.timezone} · {user.locale.toUpperCase()}</strong>
        </div>
        <h3>{t('draft')}</h3>
      </>}
      <label className="field">{t('fullName')}
        <input data-focus className="control" required autoComplete="name" name="name"
          aria-invalid={checked && !name.trim()} value={name} onChange={(event) => setName(event.target.value)} />
        {checked && !name.trim() && <span className="field-error" role="alert">{t('nameInvalid')}</span>}
      </label>
      <label className="field">{t('language')}
        <select className="control" value={locale} onChange={(event) => setLocale(event.target.value as Locale)}>
          <option value="ru" lang="ru">Русский</option><option value="en" lang="en">English</option>
        </select>
      </label>
      <label className="field">{t('timezone')}
        <input className="control" list="timezones" name="timezone" required autoComplete="off"
          value={timezone} onChange={(event) => setTimezone(event.target.value)} aria-invalid={checked && !validZone} />
        {checked && !validZone && <span className="field-error" role="alert">{t('zoneInvalid')}</span>}
      </label>
      <datalist id="timezones">{zones.map((zone) => <option value={zone} key={zone} />)}</datalist>
      {mutation.isError && errorKey(mutation.error) !== 'stale' && <Problem reason={mutation.error} />}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={mutation.isPending} />
        <Submit busy={mutation.isPending} disabled={!changed || (stale && user.version === initial.version)}>
          {stale ? t('reapply') : base('save')}
        </Submit>
      </div>
    </form>
  </Dialog>
}

function LeaveOrganization({ close }: { close: () => void }) {
  const { session, tenant, key } = useSite()
  const { membership_id, membership_version } = tenant
  const { refresh } = useIdentity()
  const t = useText(teamText)
  const cache = useQueryClient()
  const navigate = useNavigate()
  const [confirmation, setConfirmation] = useState('')
  const [openedVersion] = useState(membership_version)
  const valid = canLeaveOrganization(tenant.name, confirmation)
  const leave = useCommand<void>(async () => {
    cache.removeQueries({ queryKey: key })
    const fresh = await refresh(true).catch(() => {
      // The removal succeeded even if the following profile read failed.
      const remaining = { ...session, tenants: session.tenants.filter(({ id }) => id !== tenant.id) }
      cache.setQueryData(sessionQuery, remaining)
      return remaining
    })
    const next = fresh?.tenants[0]
    navigate(next ? tenantUrl(next.slug) : '/', { replace: true })
  })
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!valid || !membership_id || !membership_version || leave.isPending) return
    leave.mutate({
      path: '/members/' + encodeURIComponent(membership_id),
      options: { method: 'DELETE', version: membership_version },
    }, {
      onError: () => { void refresh().catch(() => undefined) },
    })
  }
  return <Dialog title={t('leave')} onClose={close} busy={leave.isPending}>
    <form className="dialog-form" onSubmit={submit}>
      <div className="note warning"><CircleAlert size={18} aria-hidden />{t('leaveHint')}</div>
      <label className="field">{t('confirmLeave')} · {tenant.name}
        <input data-focus className="control" required autoComplete="off" spellCheck={false}
          value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
      </label>
      {membership_version !== openedVersion && <p className="small">{t('staleCurrent')} · {t(tenant.role)}</p>}
      {leave.isError && <Problem reason={leave.error} />}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={leave.isPending} />
        <Submit busy={leave.isPending} disabled={!valid} danger>{t('leaveConfirm')}</Submit>
      </div>
    </form>
  </Dialog>
}

export function ProfilePage() {
  const { session: { user, tenants }, tenant } = useSite()
  const { logout } = useIdentity()
  const leave = useMutation({ mutationFn: logout })
  const [edit, setEdit] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const t = useText(teamText)
  const external = useText(integrationText)
  useTitle(t('profile'))
  return <section className="page profile-page">
    <header className="page-head"><h1>{t('profile')}</h1></header>
    <div className="profile-layout">
      <div className="profile-group">
        <div className="profile-card bordered">
          <div className="person">
            <Avatar name={user.name} id={user.id} size="huge" />
            <div className="person-copy">
              <h2>{user.name}</h2>
              <p className="muted">{user.email}</p>
            </div>
          </div>
          <button type="button" className="button" onClick={() => setEdit(true)}>
            <Pencil size={15} aria-hidden />{t('profileEdit')}
          </button>
          <dl className="profile-data">
            <dt>{t('language')}</dt><dd>{user.locale === 'ru' ? 'Русский' : 'English'}</dd>
            <dt>{t('timezone')}</dt><dd>{user.timezone}</dd>
          </dl>
          <div className="profile-tools">
            <PersonalPreferences />
            <FeatureGate module="INTEGRATIONS">
              <Link to={tenantUrl(tenant.slug, '/profile/tokens')} className="button">
                <KeyRound size={16} aria-hidden />{external('tokens')}
              </Link>
            </FeatureGate>
          </div>
        </div>
        <FeatureGate module="CHANNELS"><PushSettings /></FeatureGate>
      </div>
      <div className="profile-group">
        <section className="profile-organizations">
          <h2>{t('organization')}</h2>
          {tenants.map((org) => <Link className="org-row" to={tenantUrl(org.slug)} key={org.id}
            aria-current={org.id === tenant.id ? 'true' : undefined}>
            <Building2 size={19} aria-hidden />
            <div className="person-copy">
              <span className="person-name">{org.name}</span>
              <span className="person-extra">{t(org.role)}</span>
            </div>
            {org.id === tenant.id ? <Check size={17} aria-label={t('current')} /> : <ChevronRight size={17} aria-hidden />}
          </Link>)}
        </section>
        <FeatureGate module="IDENTITY"><CompanyProfile /></FeatureGate>
      </div>
    </div>
    <div className="profile-exit">
      <button className="button" type="button" disabled={leave.isPending} onClick={() => leave.mutate()}>
        <LogOut size={15} aria-hidden />{t('logout')}
      </button>
      {tenant.membership_id && tenant.membership_version && <button className="text-action negative" type="button"
        onClick={() => setLeaving(true)}>{t('leave')}</button>}
    </div>
    {leaving && <LeaveOrganization close={() => setLeaving(false)} />}
    {leave.isError && <Problem reason={leave.error} />}
    {edit && <EditProfile close={() => setEdit(false)} />}
  </section>
}
