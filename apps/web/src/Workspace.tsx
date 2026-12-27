import { useMutation } from '@tanstack/react-query'
import {
  Check, ChevronsUpDown, ChevronRight, LogOut, Menu, PanelLeftClose, PanelLeftOpen, UserRound, Users,
} from 'lucide-react'
import { useState } from 'react'
import { Link, NavLink, Route, Routes, useLocation } from 'react-router-dom'
import { LanguageSwitch, Logo } from './frame'
import { tenantUrl, type Session, type Tenant } from './identity'
import { useText } from './locale'
import { Members } from './Members'
import { canReadTeam, initials } from './organization'
import { ProfilePage } from './Profile'
import { useIdentity } from './session'
import { teamText } from './team-text'
import { Avatar, Dialog, Dropdown, Problem } from './ui'
import { WorkProvider, useSite } from './work-context'
import './styles/workspace.css'

function OrganizationSwitch({ onNavigate }: { onNavigate?: () => void }) {
  const { session, tenant } = useSite()
  const t = useText(teamText)
  return <Dropdown label={t('organizations')} className="org-switch" side="start" buttonClass="org-switch-button"
    trigger={<>
      <span className="org-mark" aria-hidden>{initials(tenant.name)}</span>
      <span className="org-name truncate">{tenant.name}</span>
      <ChevronsUpDown size={16} aria-hidden />
    </>}>
    {(close) => <>
      <span className="menu-caption">{t('organizations')}</span>
      {session.tenants.map((org) => (
        <Link className="menu-item" key={org.id} to={tenantUrl(org.slug)}
          aria-current={org.id === tenant.id ? 'page' : undefined}
          onClick={() => { close(); onNavigate?.() }}>
          <span className="org-mark">{initials(org.name)}</span>
          <span className="truncate">{org.name}</span>
          {org.id === tenant.id && <Check size={16} aria-hidden />}
        </Link>
      ))}
    </>}
  </Dropdown>
}

function AccountMenu() {
  const { session: { user }, path } = useSite()
  const { logout } = useIdentity()
  const t = useText(teamText)
  const leave = useMutation({ mutationFn: logout })
  return <Dropdown buttonClass="account-toggle" label={t('profile') + ' · ' + user.name}
    className="account-menu" trigger={<Avatar name={user.name} id={user.id} />}>
    {(close) => <>
      <div className="person-copy account-details">
        <strong className="truncate">{user.name}</strong>
        <span className="person-extra truncate">{user.email}</span>
      </div>
      <hr />
      <Link to={path('/profile')} className="menu-item" onClick={close}>
        <UserRound size={16} aria-hidden />{t('profile')}
      </Link>
      <button className="menu-item" type="button" disabled={leave.isPending} onClick={() => leave.mutate()}>
        <LogOut size={16} aria-hidden />{t('logout')}
      </button>
      {leave.isError && <Problem reason={leave.error} />}
    </>}
  </Dropdown>
}

function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const t = useText(teamText)
  const { path, tenant } = useSite()
  const { pathname } = useLocation()
  return <>
    <OrganizationSwitch onNavigate={onNavigate} />
    <nav className="side-nav" aria-label={t('nav')}>
      <div className="nav-block">
        <NavLink className={'nav-link' + (pathname === path('/home') ? ' active' : '')}
          to={path('/profile')} title={t('profile')} onClick={onNavigate}>
          <UserRound size={18} aria-hidden /><span>{t('profile')}</span>
        </NavLink>
        {canReadTeam(tenant.role) && <NavLink className="nav-link" title={t('people')}
          to={path('/admin/members')} onClick={onNavigate}>
          <Users size={18} aria-hidden /><span>{t('people')}</span>
        </NavLink>}
      </div>
    </nav>
  </>
}

function Shell() {
  const t = useText(teamText)
  const { path, tenant } = useSite()
  const { pathname } = useLocation()
  const [collapsed, setCollapsed] = useState(false)
  const [drawer, setDrawer] = useState(false)
  return <div className={'workspace' + (collapsed ? ' is-collapsed' : '')}>
    <a className="skip-link" href="#content">{t('skip')}</a>
    <aside className="side">
      <div className="side-head">
        <Link className="brand-link" to={path('/home')}><Logo /></Link>
        <button type="button" className="icon-button" aria-label={t(collapsed ? 'expand' : 'collapse')}
          title={t(collapsed ? 'expand' : 'collapse')} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <PanelLeftOpen size={17} aria-hidden /> : <PanelLeftClose size={17} aria-hidden />}
        </button>
      </div>
      <Navigation />
    </aside>
    {drawer && <Dialog title={<Logo />} onClose={() => setDrawer(false)} className="mobile-drawer" size="drawer">
      <Navigation onNavigate={() => setDrawer(false)} />
    </Dialog>}
    <div className="work-right">
      <header className="topbar">
        <button type="button" aria-label={t('openMenu')} className="icon-button mobile-open" onClick={() => setDrawer(true)}>
          <Menu aria-hidden size={21} />
        </button>
        <div className="breadcrumbs">
          <Link className="truncate" to={path('/home')}>{tenant.name}</Link>
          <ChevronRight size={14} aria-hidden />
          <span className="truncate">{pathname === path('/admin/members') ? t('people') : t('profile')}</span>
        </div>
        <div className="topbar-tools"><LanguageSwitch /><AccountMenu /></div>
      </header>
      <main className="main-content" id="content" tabIndex={-1}>
        <Routes>
          <Route path="home" element={<ProfilePage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="admin/members" element={<Members />} />
          <Route path="*" element={<Problem reason={{ status: 404 }} />} />
        </Routes>
      </main>
    </div>
  </div>
}

export function Workspace({ session, tenant }: { session: Session; tenant: Tenant }) {
  return <WorkProvider session={session} tenant={tenant}><Shell /></WorkProvider>
}
