import { FinishSignIn } from './CompanySignIn'
import { lazy, Suspense, useEffect, useState } from 'react'
import { ArrowRight, ShieldOff } from 'lucide-react'
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { Auth, AuthShell } from './Auth'
import { authText } from './auth-text'
import { readTicket, safeReturn, tenantUrl, type Session } from './identity'
import { useText, useTitle } from './locale'
import { SessionProvider, useIdentity } from './session'
import { AppStatus } from './frame'

const Workspace = lazy(() => import('./Workspace').then(({ Workspace }) => ({ default: Workspace })))
const PublicForm = lazy(() => import('./PublicForm'))

function NoWorkspace({ session }: { session: Session }) {
  const { logout } = useIdentity()
  const t = useText(authText)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const title = t(session.tenants.length ? 'noAccess' : 'noTenant')
  useTitle(title)
  return (
    <AuthShell>
      <span className="auth-status-icon"><ShieldOff size={25} aria-hidden /></span>
      <h1 className="auth-title">{title}</h1>
      <p className="auth-description">{t('askJoin')}</p>
      <div className="auth-form">
        {session.tenants.map((tenant) => (
          <Link className="button wide" key={tenant.id} to={tenantUrl(tenant.slug)}>
            <span className="truncate">{tenant.name}</span><ArrowRight size={17} aria-hidden />
          </Link>
        ))}
        <button type="button" className="text-action" disabled={busy} onClick={() => {
          setBusy(true)
          void logout().catch(() => setFailed(true)).finally(() => setBusy(false))
        }}>{t('signOut')}</button>
        {failed && <p className="note error" role="alert">{t('offline')}</p>}
      </div>
    </AuthShell>
  )
}

function Gate() {
  const { session, explicitLogout } = useIdentity()
  const location = useLocation()
  const { slug } = useParams()
  if (!session) {
    if (location.pathname === '/login') return <Auth key={location.key} />
    // Never carry a previous user's project URL into the next deliberate sign-in.
    const next = explicitLogout ? null : safeReturn(location.pathname + location.search)
    return <Navigate to="/login" state={{ next }} replace />
  }
  if (!slug) {
    if (!session.tenants.length) return <NoWorkspace session={session} />
    const next = safeReturn(location.state?.next)
    return <Navigate to={next ?? tenantUrl(session.tenants[0]!.slug)} replace />
  }
  const tenant = session.tenants.find((item) => item.slug === slug)
  if (!tenant) return <NoWorkspace session={session} />
  return (
    <Suspense fallback={<AppStatus />}>
      <Workspace key={session.user.id + ':' + tenant.id} session={session} tenant={tenant} />
    </Suspense>
  )
}

function PublicAction() {
  const { key, pathname } = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    // Following another mail link in the same tab can reuse the browser's default history key.
    function revisit(event: HashChangeEvent) {
      // A late event can belong to a link already consumed or superseded in this tab.
      // Only the current fragment may replace the mounted form and its draft.
      if (event.newURL !== window.location.href) return
      const url = new URL(event.newURL)
      if (url.pathname === pathname && readTicket(url.search, url.hash)) {
        navigate(pathname + url.search + url.hash, { replace: true })
      }
    }
    window.addEventListener('hashchange', revisit)
    return () => window.removeEventListener('hashchange', revisit)
  }, [pathname, navigate])
  return <Auth key={key} />
}

export function App() {
  return (
    <SessionProvider>
      <Routes>
        <Route path="/forms/:tenant/:form" element={<Suspense fallback={<AppStatus />}><PublicForm /></Suspense>} />
        <Route path="/auth/oidc/callback" element={<AuthShell><FinishSignIn /></AuthShell>} />
        <Route path="/reset" element={<PublicAction />} />
        <Route path="/invite" element={<PublicAction />} />
        <Route path="/t/:slug/*" element={<Gate />} />
        <Route path="*" element={<Gate />} />
      </Routes>
    </SessionProvider>
  )
}
