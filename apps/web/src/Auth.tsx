import { CompanySignIn } from './CompanySignIn'
import { useQuery } from '@tanstack/react-query'
import {
  AlarmClockOff,
  AlertCircle,
  ArrowLeft,
  CircleCheckBig,
  Eye,
  EyeOff,
  LayoutDashboard,
  LoaderCircle,
  LockKeyhole,
  Mail,
  MailCheck,
  UserRound,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { authRequest } from './api'
import {
  authCommand,
  authError,
  validateAuth,
  type AuthMode,
  type Credentials,
  type FieldIssues,
} from './auth-form'
import { authText } from './auth-text'
import { LanguageSwitch, Logo } from './frame'
import { readTicket, tenantUrl, type AuthOptions } from './identity'
import { useText, useTitle } from './locale'
import { useIdentity } from './session'
import './styles/auth.css'

type AuthLabel = keyof typeof authText
type AuthState = 'linkSent' | 'resetDone' | 'accepted' | 'invalidLink'
const actions = {
  login: ['login', 'enter'],
  recover: ['recover', 'send'],
  reset: ['reset', 'change'],
  join: ['welcome', 'accept'],
  confirm: ['welcome', 'accept'],
} as const
const emptyFields = { email: '', name: '', password: '', repeat: '' }

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main className="auth-root" data-drawn="">
      <section className="auth-identity">
        <header className="auth-bar">
          <Logo />
          <LanguageSwitch />
        </header>
        <div className="auth-stage">
          <div className="auth-box">{children}</div>
        </div>
      </section>
      <aside className="auth-art" aria-hidden>
        <picture className="auth-scene">
          <source media="(max-width: 880px)" srcSet="/horizon.svg" />
          <img src="/summit.svg" width="1000" height="1160" alt="" />
        </picture>
      </aside>
    </main>
  )
}

export function Auth() {
  const { session, refresh, logout, expire } = useIdentity()
  const t = useText(authText)
  const navigate = useNavigate()
  const { pathname, search, hash } = useLocation()
  const [ticket] = useState(() => readTicket(search, hash))
  const [enterExisting, setEnterExisting] = useState(false)
  const invite = pathname === '/invite'
  const reset = pathname === '/reset'
  const [status, setStatus] = useState<AuthState | null>(invite && !ticket ? 'invalidLink' : null)
  const [fields, setFields] = useState<Credentials>(emptyFields)
  const [issues, setIssues] = useState<FieldIssues>({})
  const [error, setError] = useState<AuthLabel | null>(null)
  const [busy, setBusy] = useState<'submit' | 'demo' | 'logout' | null>(null)
  const [show, setShow] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const mode: AuthMode = invite
    ? session
      ? 'confirm'
      : enterExisting
        ? 'login'
        : 'join'
    : reset
      ? ticket
        ? 'reset'
        : 'recover'
      : 'login'
  const [title, submitLabel] = actions[mode]
  const options = useQuery({
    queryKey: ['auth', 'options'],
    enabled: !invite && !reset,
    queryFn: ({ signal }) => authRequest<AuthOptions>('options', { signal }),
  })
  useTitle(t(status ?? title))

  useLayoutEffect(() => {
    // Redact the bearer token before any further navigation. Keep it only for this mounted form.
    if (invite || reset) window.history.replaceState(window.history.state, '', pathname)
  }, [invite, reset, pathname])

  useEffect(() => {
    if (status) heading.current?.focus()
  }, [status])

  function bind(key: keyof Credentials) {
    return {
      id: 'auth-' + key,
      name: key,
      value: fields[key],
      required: true,
      'aria-invalid': Boolean(issues[key]),
      'aria-describedby': issues[key]
        ? key + '-error'
        : key === 'password' && mode !== 'login'
          ? 'password-hint'
          : undefined,
      onChange: (event: FormEvent<HTMLInputElement>) => {
        const value = event.currentTarget.value
        setFields((old) => ({ ...old, [key]: value }))
        setIssues((old) => ({ ...old, [key]: undefined }))
        setError(null)
      },
    }
  }
  function issue(key: keyof Credentials) {
    const message = issues[key]
    return (
      message && (
        <span className="field-error" id={key + '-error'} role="alert">
          {t(message)}
        </span>
      )
    )
  }
  function clearForm() {
    setFields(emptyFields)
    setShow(false)
    setIssues({})
    setError(null)
  }

  async function send(action: NonNullable<typeof busy>) {
    if (busy) return
    setBusy(action)
    setError(null)
    try {
      if (action === 'logout') {
        await logout()
        clearForm()
        setEnterExisting(true)
        return
      }
      const command =
        action === 'demo' ? { action: 'demo', body: undefined } : authCommand(mode, ticket, fields)
      await authRequest(command.action, {
        method: 'POST',
        body: command.body,
        csrfToken: session?.csrf_token,
      })
      clearForm()
      if (mode === 'recover') {
        setStatus('linkSent')
      } else if (mode === 'reset') {
        expire()
        setStatus('resetDone')
      } else {
        const fresh = await refresh(true)
        if (mode === 'join' || mode === 'confirm') {
          if (fresh) {
            const added = fresh.tenants.find((tenant) => !session?.tenants.some(({ id }) => id === tenant.id))
            navigate(added ? tenantUrl(added.slug) : '/', { replace: true })
          } else setStatus('accepted')
        } else if (!fresh) setError('incorrect')
      }
    } catch (reason) {
      const label = authError(reason, mode)
      if (label === 'expired') setStatus('invalidLink')
      else setError(label)
    } finally {
      setBusy(null)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const invalid = validateAuth(mode, fields)
    setIssues(invalid)
    const first = Object.keys(invalid)[0]
    if (first) {
      document.getElementById('auth-' + first)?.focus()
      return
    }
    void send('submit')
  }

  const back = (
    <Link className="auth-back" to="/login" replace>
      <ArrowLeft size={16} aria-hidden />
      {t('back')}
    </Link>
  )
  if (status) {
    const invalid = status === 'invalidLink'
    const note =
      status === 'linkSent'
        ? 'sentHint'
        : status === 'resetDone'
          ? 'resetHint'
          : status === 'accepted'
            ? 'acceptedHint'
            : invite
              ? 'askInvite'
              : 'expired'
    const Icon = status === 'linkSent' ? MailCheck : invalid ? AlarmClockOff : CircleCheckBig
    return (
      <AuthShell>
        <span className="auth-status-icon">
          <Icon aria-hidden size={27} />
        </span>
        <h1 className="auth-title ts-title" ref={heading} tabIndex={-1}>
          {t(status)}
        </h1>
        <p className="auth-description">{t(note)}</p>
        {invalid && reset && (
          <Link className="auth-back" to="/reset" replace>
            {t('newLink')}
          </Link>
        )}
        <div>{back}</div>
      </AuthShell>
    )
  }

  return (
    <AuthShell>
      <h1 className="auth-title ts-title">{t(title)}</h1>
      {mode === 'recover' && <p className="auth-description">{t('recoverHint')}</p>}
      {mode === 'join' && <p className="auth-description">{t('welcomeHint')}</p>}
      <form className="auth-form" onSubmit={submit} method="post" noValidate aria-busy={!!busy}>
        {(mode === 'login' || mode === 'recover') && (
          <label className="field" htmlFor="auth-email">
            {t('email')}
            <span className="auth-control">
              <Mail size={18} aria-hidden />
              <input
                {...bind('email')}
                className="control"
                type="email"
                placeholder="name@company.ru"
                autoComplete="username"
                spellCheck={false}
                inputMode="email"
              />
            </span>
            {issue('email')}
          </label>
        )}
        {mode === 'join' && (
          <label className="field" htmlFor="auth-name">
            {t('fullName')}
            <input
              {...bind('name')}
              className="control"
              type="text"
              autoComplete="name"
              placeholder={t('nameExample')}
            />
            {issue('name')}
          </label>
        )}
        {mode === 'confirm' && session && (
          <div className="auth-user">
            <UserRound size={23} aria-hidden />
            <div>
              <span className="muted small">{t('identity')}</span>
              <strong>{session.user.email}</strong>
            </div>
          </div>
        )}
        {mode !== 'confirm' && mode !== 'recover' && (
          <div className="field">
            <div className="auth-field-heading">
              <label htmlFor="auth-password">{t('password')}</label>
              {mode === 'login' && (
                <Link to="/reset" reloadDocument>
                  {t('forgot')}
                </Link>
              )}
            </div>
            <span className="auth-control auth-password">
              <LockKeyhole size={18} aria-hidden />
              <input
                {...bind('password')}
                className="control password"
                placeholder={mode === 'login' ? t('passwordPrompt') : undefined}
                type={show ? 'text' : 'password'}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              />
              <button
                type="button"
                className="icon-button"
                aria-label={t(show ? 'hide' : 'show')}
                title={t(show ? 'hide' : 'show')}
                onClick={() => setShow(!show)}
              >
                {show ? <EyeOff size={19} aria-hidden /> : <Eye size={19} aria-hidden />}
              </button>
            </span>
            {mode !== 'login' && !issues.password && (
              <span id="password-hint" className="field-hint">
                {t('passwordHint')}
              </span>
            )}
            {issue('password')}
          </div>
        )}
        {(mode === 'reset' || mode === 'join') && (
          <label className="field" htmlFor="auth-repeat">
            {t('passwordRepeat')}
            <input
              {...bind('repeat')}
              className="control"
              type={show ? 'text' : 'password'}
              autoComplete="new-password"
            />
            {issue('repeat')}
          </label>
        )}
        {error && (
          <p className="note error" role="alert">
            <AlertCircle size={16} aria-hidden />
            {t(error)}
          </p>
        )}
        <button type="submit" className="button primary ts-button wide auth-go" disabled={!!busy}>
          {busy === 'submit' && <LoaderCircle aria-hidden size={17} className="spin" />}
          {t(submitLabel)}
        </button>
        {mode === 'confirm' && (
          <button className="text-action" type="button" disabled={!!busy} onClick={() => void send('logout')}>
            {t('signOut')}
          </button>
        )}
        {invite && !session && (
          <button
            className="text-action"
            type="button"
            disabled={!!busy}
            onClick={() => {
              clearForm()
              setEnterExisting(!enterExisting)
            }}
          >
            {t(enterExisting ? 'welcome' : 'enter')}
          </button>
        )}
      </form>
      {mode === 'login' && !invite && options.data?.oidc_enabled && <CompanySignIn disabled={!!busy} />}
      {mode === 'login' && !invite && options.data?.demo_enabled === true && (
        <>
          <div className="auth-or">{t('or')}</div>
          <button
            type="button"
            className="button wide"
            disabled={!!busy}
            title={t('demoHint')}
            onClick={() => void send('demo')}
          >
            {busy === 'demo' ? (
              <LoaderCircle aria-hidden size={17} className="spin" />
            ) : (
              <LayoutDashboard aria-hidden size={17} />
            )}
            {t('demo')}
          </button>
        </>
      )}
      {mode !== 'login' && back}
    </AuthShell>
  )
}
