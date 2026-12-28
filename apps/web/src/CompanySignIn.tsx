import { useEffect, useRef, useState } from 'react'
import { Building2, ShieldCheck } from 'lucide-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import type { IdentityConnection } from '../../../packages/contracts/src/federation'
import { authRequest } from './api'
import { useIdentity } from './session'
import { useSite } from './work-context'
import { tenantUrl } from './identity'
import { directoryText } from './directory-text'
import { useText, useTitle } from './locale'
import { Cancel, Dialog, Problem, Submit } from './ui'

function useProvider() {
  const { session } = useIdentity()
  return useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async (slug: string) => {
      const { url } = await authRequest<{ url: string }>('oidc/start', {
        method: 'POST',
        csrfToken: session?.csrf_token,
        body: { slug, mode: session ? 'link' : 'login' },
      })
      const destination = new URL(url)
      if (destination.protocol !== 'https:' || destination.username || destination.password)
        throw new Error('Rejected destination')
      window.location.assign(destination.href)
    },
  })
}
export function CompanySignIn({ disabled }: { disabled: boolean }) {
  const t = useText(directoryText)
  const request = useProvider()
  const [open, setOpen] = useState(false)
  const [slug, change] = useState('')
  const busy = request.isPending || request.isSuccess
  if (!open)
    return (
      <button
        className="button wide"
        style={{ marginTop: 16 }}
        disabled={disabled}
        onClick={() => setOpen(true)}
        type="button"
      >
        <Building2 size={17} aria-hidden />
        {t('provider')}
      </button>
    )
  return (
    <form
      className="auth-form"
      style={{ marginTop: 24 }}
      onSubmit={(e) => {
        e.preventDefault()
        if (!busy && slug.trim()) request.mutate(slug.trim())
      }}
    >
      <label className="field">
        {t('slug')}
        <input
          className="input"
          placeholder="north"
          value={slug}
          onChange={(e) => change(e.target.value)}
          autoFocus
          required
          autoCapitalize="none"
          spellCheck={false}
          autoComplete="organization"
          maxLength={63}
        />
      </label>
      <p className="small muted">{t('codeHint')}</p>
      {request.isError && (
        <p role="alert" className="note error">
          {t('cancelled')}
        </p>
      )}
      <button className="button wide" type="submit" disabled={disabled || busy || !slug.trim()}>
        {t(busy ? 'redirect' : 'continue')}
      </button>
    </form>
  )
}

export function FinishSignIn() {
  const { session, refresh } = useIdentity()
  const location = useLocation()
  const navigate = useNavigate()
  const t = useText(directoryText)
  const [failed, fail] = useState(false)
  const started = useRef(false)
  useTitle(t('provider'))
  useEffect(() => {
    if (started.current) return
    started.current = true
    const params = new URLSearchParams(location.search)
    // Remove the authorization code from history before any onward navigation.
    window.history.replaceState(window.history.state, '', location.pathname)
    const state = params.get('state')
    const code = params.get('code')
    const iss = params.get('iss') ?? undefined
    if (
      !state ||
      !code ||
      params.has('error') ||
      params.getAll('code').length !== 1 ||
      params.getAll('state').length !== 1 ||
      params.getAll('iss').length > 1
    ) {
      fail(true)
      return
    }
    void authRequest('oidc/complete', {
      method: 'POST',
      csrfToken: session?.csrf_token,
      body: { state, code, iss },
    })
      .then(() => refresh(true))
      .then((current) => {
        const org = current?.tenants.find((tenant) => tenant.id === state.slice(0, 36))
        if (!org) throw new Error('No matching organization')
        navigate(tenantUrl(org.slug, session ? '/profile' : '/home'), { replace: true })
      })
      .catch(() => fail(true))
  }, [location, navigate, refresh, session])
  return (
    <>
      <h1 className="auth-title">{t('provider')}</h1>
      {failed ? (
        <>
          <p role="alert" className="note error">
            {t('cancelled')}
          </p>
          <Link className="auth-back" to="/login" replace>
            {t('back')}
          </Link>
        </>
      ) : (
        <p role="status">{t('checking')}</p>
      )}
    </>
  )
}

export function CompanyProfile() {
  const { key, api, path, tenant } = useSite()
  const t = useText(directoryText)
  const [confirm, set] = useState(false)
  const request = useProvider()
  const admin = tenant.role === 'admin' || tenant.role === 'owner'
  const query = useQuery({
    queryKey: [...key, 'oidc'],
    queryFn: ({ signal }) => api.request<IdentityConnection>('/oidc', { signal }),
    retry: false,
  })
  const detach = useMutation({
    mutationFn: () => api.request<void>('/oidc', { method: 'DELETE' }),
    onSuccess: () => {
      set(false)
      void query.refetch()
    },
  })
  const data = query.data
  if (!data || (!admin && !data.enabled && !data.linked)) return null
  return (
    <section className="profile-organizations">
      <h2>{t('provider')}</h2>
      {data.issuer && (
        <div className="org-row">
          <ShieldCheck aria-hidden size={20} />
          <div className="person-copy">
            <span className="person-name">{new URL(data.issuer).host}</span>
            <span className="person-extra">
              {t(data.managed ? 'managed' : data.scoped ? 'manual' : data.linked ? 'connected' : 'pairing')}
            </span>
          </div>
        </div>
      )}
      <div className="page-toolbar">
        {!data.managed &&
          !data.scoped &&
          (data.linked ? (
            <button className="button" type="button" onClick={() => set(true)}>
              {t('disconnect')}
            </button>
          ) : data.enabled ? (
            <button
              className="button"
              type="button"
              disabled={request.isPending || request.isSuccess}
              onClick={() => request.mutate(tenant.slug)}
            >
              {t('connect')}
            </button>
          ) : null)}
        {admin && (
          <Link className="button" to={path('/admin/directory')}>
            <Building2 size={16} aria-hidden />
            {t('title')}
          </Link>
        )}
      </div>
      {request.isError && <Problem reason={request.error} />}
      {confirm && (
        <Dialog title={t('disconnect')} onClose={() => set(false)} busy={detach.isPending} size="small">
          <form
            className="dialog-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (!detach.isPending) detach.mutate()
            }}
          >
            <p>{t('disconnectHint')}</p>
            {detach.isError && <Problem reason={detach.error} />}
            <footer className="dialog-actions">
              <Cancel onClick={() => set(false)} disabled={detach.isPending} />
              <Submit busy={detach.isPending} danger>
                {t('disconnect')}
              </Submit>
            </footer>
          </form>
        </Dialog>
      )}
    </section>
  )
}
