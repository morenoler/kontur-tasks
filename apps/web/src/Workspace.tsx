import { useMutation } from '@tanstack/react-query'
import { FeatureProvider, FeatureGate, PortfolioGate } from './features'
import { featureText } from './feature-text'
import { planText } from './plan-text'
import { portfolioText } from './portfolio-text'
import { aiText } from './ai-text'
import {WandSparkles,BriefcaseBusiness,LifeBuoy,Cable,CalendarRange,LayoutDashboard,ListChecks,SlidersHorizontal,Target} from 'lucide-react'
import { goalText } from './goal-text'
import {
  BookOpen, Building2, Check, ChevronDown, ChevronsUpDown, Command, Folders, History, House, Keyboard, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Plus, Search, Star, UserRound, Users, UsersRound,
} from 'lucide-react'
import { Fragment, lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { sections, safeOrder } from '../../../packages/contracts/src/navigation'
import { dashboardText } from './dashboard-text'
import { integrationText } from './integration-text'
import { commandKey, commandsText } from './command-model'
import { Link, NavLink, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom'
import { LanguageSwitch, Loading, Logo } from './frame'
import { tenantUrl, type Session, type Tenant } from './identity'
import { useText } from './locale'
import { CreateButton, editableTarget, IssueProvider, issueBackground } from './issue-context'
import { GlobalSearch } from './GlobalSearch'
import Home from './Home'
import { searchText } from './search-text'
import { Members } from './Members'
import { LiveSync } from './LiveSync'
import { Notifications } from './Notifications'
import { canManageTeam, canReadTeam, initials } from './organization'
import { ProfilePage } from './Profile'
import { ProjectMark, ProjectsProvider, useProjects } from './project-context'
import { projectText } from './project-text'
import { projectRoute } from './projects'
import { ProjectPage, Projects } from './ProjectPages'
import { useIdentity } from './session'
import { teamText } from './team-text'
import { Avatar, Dialog, Dropdown, Problem } from './ui'
import { WorkProvider, useSite } from './work-context'
import './styles/workspace.css'

const Discovery = lazy(() => import('./Discovery'))
const Portal = lazy(() => import('./Portal'))
const Directory = lazy(() => import('./Directory'))
const Sandbox = lazy(() => import('./Sandbox'))
const Assistant = lazy(() => import('./Assistant'))
const Portfolio = lazy(() => import('./Portfolio'))
const Plans = lazy(() => import('./Plans'))
const Goals = lazy(() => import('./Goals'))
const FeatureSettings = lazy(() => import('./FeatureSettings'))
const Dashboards = lazy(() => import('./Dashboards'))
const SearchPage = lazy(() => import('./SearchPage'))
const IssueCard = lazy(() => import('./IssueCard'))
const Catalogs = lazy(() => import('./Catalogs'))
const Jobs = lazy(() => import('./Jobs'))
const Groups = lazy(() => import('./AccessSettings').then(({ Groups }) => ({ default: Groups })))
const Integrations = lazy(() => import('./Integrations'))
const Tokens = lazy(() => import('./Tokens'))
const Audit = lazy(() => import('./Audit'))
const Commands = lazy(() => import('./Commands'))

function OrganizationSwitch({ onNavigate }: { onNavigate?: () => void }) {
  const { session, tenant } = useSite()
  const t = useText(teamText)
  return <Dropdown label={t('organizations') + ' · ' + tenant.name} className="org-switch" side="start" buttonClass="org-switch-button"
    trigger={<>
      <span className="org-mark" aria-hidden><Building2 size={17} /></span>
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

type CommandPanel = 'palette' | 'help'

function AccountMenu({ setPanel }: { setPanel: (panel: CommandPanel) => void }) {
  const { session: { user }, path } = useSite()
  const { logout } = useIdentity()
  const t = useText(teamText)
  const leave = useMutation({ mutationFn: logout })
  const text = useText(commandsText)
  return <Dropdown buttonClass="account-toggle" label={t('profile') + ' · ' + user.name}
    className="account-menu" trigger={<>
      <Avatar name={user.name} id={user.id} />
      <span className="account-name truncate">{user.name}</span>
      <ChevronDown size={15} aria-hidden />
    </>}>
    {(close) => <>
      <div className="person-copy account-details">
        <strong className="truncate">{user.name}</strong>
        <span className="person-extra truncate">{user.email}</span>
      </div>
      <hr />
      <Link to={path('/profile')} className="menu-item" onClick={close}>
        <UserRound size={16} aria-hidden />{t('profile')}
      </Link>
      <button type="button" className="menu-item" aria-keyshortcuts="Control+k Meta+k" onClick={() => { close(); setPanel('palette') }}>
        <Command size={16} aria-hidden />{text('palette')}
      </button>
      <button type="button" className="menu-item" aria-keyshortcuts="?" onClick={() => { close(); setPanel('help') }}>
        <Keyboard size={16} aria-hidden />{text('help')}
      </button>
      <button className="menu-item" type="button" disabled={leave.isPending} onClick={() => leave.mutate()}>
        <LogOut size={16} aria-hidden />{t('logout')}
      </button>
      {leave.isError && <Problem reason={leave.error} />}
    </>}
  </Dropdown>
}

function NavigationGroup({ label, children }: { label: string; children: ReactNode }) {
  const id = useId()
  const [open, setOpen] = useState(true)
  return <div className="nav-block nav-group">
    <button className="nav-group-toggle" type="button" aria-expanded={open}
      aria-controls={id} onClick={() => setOpen(value => !value)}>
      {label}<ChevronDown size={15} aria-hidden />
    </button>
    <div className="nav-block nav-group-items" id={id} data-open={open}>{children}</div>
  </div>
}

function ProjectNav({ onNavigate }: { onNavigate?: () => void }) {
  const { path } = useSite()
  const t = useText(projectText)
  const { items, create } = useProjects()
  const { pathname } = useLocation()
  return <div className="nav-block nav-projects">
    <div className="nav-caption">
      <Link to={path('/projects')} onClick={onNavigate}>{t('projects')}</Link>
      {create && <button className="icon-button" type="button" title={t('newProject')} aria-label={t('newProject')}
        onClick={() => { onNavigate?.(); create() }}><Plus size={16} aria-hidden /></button>}
    </div>
    {items.slice(0, 7).map((project) => <Link key={project.id} className="nav-link" title={project.name}
      onClick={onNavigate} to={path(projectRoute(project))}
      aria-current={pathname.startsWith(path('/p/' + project.key + '/')) ? 'page' : undefined}>
      <ProjectMark project={project} size="small" />
      <span className="truncate">{project.name}</span>
    </Link>)}
    <NavLink title={t('allProjects')} className="nav-link" to={path('/projects')} onClick={onNavigate}>
      <Folders size={18} aria-hidden /><span>{t('allProjects')}</span>
    </NavLink>
  </div>
}

function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const t = useText(teamText)
  const { path, tenant, session: { user } } = useSite()
  const p = useText(projectText)
  const search = useText(searchText)
  const external = useText(integrationText)
  const panels = useText(dashboardText)
  const features = useText(featureText)
  const goals = useText(goalText)
  const portfolio = useText(portfolioText)
  const ai = useText(aiText)
  const plans = useText(planText)
  const location = useLocation()
  const home = location.pathname === path('/home')
  const favorites = home && new URLSearchParams(location.search).get('tab') === 'favorites'
  const pane = useRef<HTMLElement>(null)

  useLayoutEffect(() => {
    const nav = pane.current
    if (!nav) return
    // Feature gates and the project directory can populate the menu after a deep link opens.
    function revealCurrent() {
      const current = nav?.querySelector<HTMLElement>('[aria-current="page"]')
      if (!nav || !current?.offsetHeight) return
      const { top, bottom } = nav.getBoundingClientRect()
      const item = current.getBoundingClientRect()
      if (item.top < top + 8) nav.scrollTop -= top - item.top + 8
      else if (item.bottom > bottom - 8) nav.scrollTop += item.bottom - bottom + 8
    }
    const observer = new MutationObserver(revealCurrent)
    observer.observe(nav, { subtree: true, childList: true })
    const size = new ResizeObserver(revealCurrent)
    size.observe(nav)
    revealCurrent()
    return () => { observer.disconnect(); size.disconnect() }
  }, [location.pathname, favorites])
  const order = safeOrder(user.preferences.sections, sections)
  const navigation = {
    home: <Link className="nav-link" aria-current={home && !favorites ? 'page' : undefined}
      to={path('/home')} title={t('greeting')} onClick={onNavigate}>
      <House size={18} aria-hidden /><span>{t('greeting')}</span>
    </Link>,
    search: <NavLink className="nav-link" to={path('/search')} title={search('search')} onClick={onNavigate}>
      <Search size={18} aria-hidden /><span>{search('search')}</span>
    </NavLink>,
    favorites: <Link className="nav-link" aria-current={favorites ? 'page' : undefined}
      to={path('/home?tab=favorites')} title={p('favorites')} onClick={onNavigate}>
      <Star size={18} aria-hidden /><span>{p('favorites')}</span>
    </Link>,
    projects: <ProjectNav onNavigate={onNavigate} />,
  }
  return <>
    <OrganizationSwitch onNavigate={onNavigate} />
    <nav className="side-nav" ref={pane} aria-label={t('nav')}>
      <div className="nav-block">
        {order.map(section => <Fragment key={section}>{navigation[section]}</Fragment>)}
      </div>
      <NavigationGroup label={t('tools')}>
        {canReadTeam(tenant.role) && <FeatureGate module="SERVICE"><NavLink className="nav-link" title={p('portal')}
          to={path('/portal')} onClick={onNavigate}>
          <LifeBuoy size={18} aria-hidden /><span>{p('portal')}</span>
        </NavLink></FeatureGate>}
        {tenant.role !== 'customer' && <FeatureGate module="REPORTS"><NavLink className="nav-link" title={panels('dashboards')}
          to={path('/dashboards')} onClick={onNavigate}>
          <LayoutDashboard size={18} aria-hidden /><span>{panels('dashboards')}</span>
        </NavLink></FeatureGate>}
        {canReadTeam(tenant.role) && <FeatureGate module="AI"><NavLink className="nav-link" title={ai('nav')}
          to={path('/assistant')} onClick={onNavigate}>
          <WandSparkles size={18} aria-hidden /><span>{ai('nav')}</span>
        </NavLink></FeatureGate>}
        {canReadTeam(tenant.role) && <PortfolioGate><NavLink className="nav-link" title={portfolio('nav')}
          to={path('/portfolio')} onClick={onNavigate}>
          <BriefcaseBusiness size={18} aria-hidden /><span>{portfolio('nav')}</span>
        </NavLink></PortfolioGate>}
        {canReadTeam(tenant.role) && <FeatureGate module="PLANS"><NavLink className="nav-link" title={plans('nav')}
          to={path('/plans')} onClick={onNavigate}>
          <CalendarRange size={18} aria-hidden /><span>{plans('nav')}</span>
        </NavLink></FeatureGate>}
        {canReadTeam(tenant.role) && <FeatureGate module="GOALS"><NavLink className="nav-link" title={goals('nav')}
          to={path('/goals')} onClick={onNavigate}>
          <Target size={18} aria-hidden /><span>{goals('nav')}</span>
        </NavLink></FeatureGate>}
      </NavigationGroup>
      <NavigationGroup label={t('management')}>
        {canReadTeam(tenant.role) && <NavLink className="nav-link" title={t('jobs')}
          to={path('/admin/jobs')} onClick={onNavigate}>
          <ListChecks size={18} aria-hidden /><span>{t('jobs')}</span>
        </NavLink>}
        {canReadTeam(tenant.role) && <NavLink className="nav-link" title={t('people')}
          to={path('/admin/members')} onClick={onNavigate}>
          <Users size={18} aria-hidden /><span>{t('people')}</span>
        </NavLink>}
        {canManageTeam(tenant.role) && <NavLink className="nav-link" title={t('groups')}
          to={path('/admin/groups')} onClick={onNavigate}>
          <UsersRound size={18} aria-hidden /><span>{t('groups')}</span>
        </NavLink>}
        {canManageTeam(tenant.role) && <NavLink className="nav-link" title={t('catalogs')}
          to={path('/admin/catalogs')} onClick={onNavigate}>
          <BookOpen size={18} aria-hidden /><span>{t('catalogs')}</span>
        </NavLink>}
        {canManageTeam(tenant.role) && <NavLink className="nav-link" title={features('name')}
          to={path('/admin/features')} onClick={onNavigate}>
          <SlidersHorizontal size={18} aria-hidden /><span>{features('name')}</span>
        </NavLink>}
        {canManageTeam(tenant.role) && <FeatureGate module="INTEGRATIONS"><NavLink className="nav-link" title={external('integrations')}
          to={path('/admin/integrations')} onClick={onNavigate}>
          <Cable size={18} aria-hidden /><span>{external('integrations')}</span>
        </NavLink></FeatureGate>}
        {canManageTeam(tenant.role) && <NavLink className="nav-link" title={t('audit')}
          to={path('/admin/audit')} onClick={onNavigate}>
          <History size={18} aria-hidden /><span>{t('audit')}</span>
        </NavLink>}
      </NavigationGroup>
    </nav>
  </>
}

function ServiceArea() {
  const { key = '', view = '' } = useParams()
  const { search } = useLocation()
  const { path } = useSite()
  if (['queues', 'ops', 'service', 'assets'].includes(view)) return <ProjectPage />
  const root = '/service/' + encodeURIComponent(key)
  if (view === 'settings') return <Navigate replace to={path(root + '/service' + search)} />
  if (['incidents', 'problems', 'changes', 'duty', 'connections'].includes(view)) {
    const params = new URLSearchParams(search)
    params.set('tab', view)
    return <Navigate replace to={path(root + '/ops?' + params)} />
  }
  return <Problem reason={{ status: 404 }} />
}

function Shell() {
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'
  const t = useText(teamText)
  const { path } = useSite()
  const location = useLocation()
  const background = issueBackground(location, path(''))
  const text = useText(commandsText)
  const [panel, setPanel] = useState<CommandPanel>()
  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || editableTarget(event.target) || document.querySelector('dialog[open]')) return
      const key = commandKey(event)
      if (key !== 'palette' && key !== 'help') return
      event.preventDefault()
      setPanel(key)
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  }, [])
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('kontur.sidebar') === 'compact' } catch { return false }
  })
  function toggleSidebar() {
    try { localStorage.setItem('kontur.sidebar', collapsed ? 'expanded' : 'compact') } catch { /* Per-tab fallback. */ }
    setCollapsed(!collapsed)
  }
  const [drawer, setDrawer] = useState(false)
  return <div className={'workspace' + (collapsed ? ' is-collapsed' : '')}>
    <a className="skip-link" href="#content">{t('skip')}</a>
    <aside className="side">
      <div className="side-head">
        <Link className="brand-link" to={path('/home')}><Logo /></Link>
        <button type="button" className="icon-button" aria-label={t(collapsed ? 'expand' : 'collapse')}
          title={t(collapsed ? 'expand' : 'collapse')} aria-expanded={!collapsed} onClick={toggleSidebar}>
          {collapsed ? <PanelLeftOpen size={17} aria-hidden /> : <PanelLeftClose size={17} aria-hidden />}
        </button>
      </div>
      <Navigation />
      <div className="side-commands">
        <button type="button" onClick={() => setPanel('palette')} aria-label={t('quickActions') + ' ' + shortcut}
          title={t('quickActions')} aria-keyshortcuts="Control+k Meta+k">
          <Command size={17} aria-hidden /><span>{t('quickActions')}</span>{' '}
          <kbd aria-hidden>{shortcut}</kbd>
        </button>
      </div>
    </aside>
    {drawer && <Dialog title={<Logo />} onClose={() => setDrawer(false)} className="mobile-drawer" size="drawer">
      <Navigation onNavigate={() => setDrawer(false)} />
    </Dialog>}
    <div className="work-right">
      <header className="topbar">
        <button type="button" aria-label={t('openMenu')} className="icon-button mobile-open" onClick={() => setDrawer(true)}>
          <Menu aria-hidden size={21} />
        </button>
        <GlobalSearch />
        <div className="topbar-tools"><CreateButton /><Notifications /><LanguageSwitch /><AccountMenu setPanel={setPanel} /></div>
      </header>
      {panel && <Suspense fallback={<Dialog title={text(panel)} onClose={() => setPanel(undefined)}><Loading /></Dialog>}>
        <Commands panel={panel} setPanel={setPanel} close={() => setPanel(undefined)} />
      </Suspense>}
      <main className="main-content" id="content" tabIndex={-1}>
        <Suspense fallback={<div className="page"><Loading /></div>}>
        <Routes location={background ?? location}>
          <Route path="i/:issueKey" element={<IssueCard />} />
          <Route path="home" element={<Home />} />
          <Route path="dashboards" element={<FeatureGate module="REPORTS" route><Dashboards /></FeatureGate>} />
          <Route path="dashboards/:id" element={<FeatureGate module="REPORTS" route><Dashboards /></FeatureGate>} />
          <Route path="assistant/:id?" element={<FeatureGate module="AI" route><Assistant /></FeatureGate>} />
          <Route path="portfolio/:id?" element={<PortfolioGate route><Portfolio /></PortfolioGate>} />
          <Route path="plans/:id?" element={<FeatureGate module="PLANS" route><Plans /></FeatureGate>} />
          <Route path="goals/:id?" element={<FeatureGate module="GOALS" route><Goals view="goals" /></FeatureGate>} />
          <Route path="teams/:id?" element={<FeatureGate module="GOALS" route><Goals view="teams" /></FeatureGate>} />
          <Route path="goal-updates" element={<FeatureGate module="GOALS" route><Goals view="inbox" /></FeatureGate>} />
          <Route path="search" element={<SearchPage />} />
          <Route path="projects" element={<Projects />} />
          <Route path="p/:key/:view" element={<ProjectPage />} />
          <Route path="discovery/:key/:view" element={<FeatureGate module="DISCOVERY" route><Discovery /></FeatureGate>} />
          <Route path="service/:key/:view" element={<ServiceArea />} />
          <Route path="admin/groups" element={<Groups />} />
          <Route path="admin/catalogs" element={<Catalogs />} />
          <Route path="admin/directory" element={<FeatureGate module="IDENTITY" route><Directory /></FeatureGate>} />
          <Route path="admin/sandbox" element={<FeatureGate module="SANDBOX" route><Sandbox /></FeatureGate>} />
          <Route path="admin/features" element={<FeatureSettings />} />
          <Route path="admin/jobs" element={<Jobs />} />
          <Route path="admin/integrations" element={<FeatureGate module="INTEGRATIONS" route><Integrations /></FeatureGate>} />
          <Route path="profile/tokens" element={<FeatureGate module="INTEGRATIONS" route><Tokens /></FeatureGate>} />
          <Route path="admin/audit" element={<Audit />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="admin/members" element={<Members />} />
          <Route path="*" element={<Problem reason={{ status: 404 }} />} />
        </Routes>
        {background && <Routes><Route path="i/:issueKey" element={<IssueCard overlay />} /></Routes>}
        </Suspense>
      </main>
    </div>
  </div>
}

export function Workspace({ session, tenant }: { session: Session; tenant: Tenant }) {
  const { pathname } = useLocation()
  const portal = tenantUrl(tenant.slug, '/portal')
  // A customer must never start the internal event stream, project index or command providers.
  if (pathname === portal || pathname.startsWith(portal + '/'))
    return <WorkProvider session={session} tenant={tenant}>
      <Suspense fallback={<Loading />}><Portal switcher={<OrganizationSwitch />} /></Suspense>
    </WorkProvider>
  if (tenant.role === 'customer') return <Navigate to={portal} replace />
  return <WorkProvider session={session} tenant={tenant}><LiveSync><FeatureProvider><ProjectsProvider><IssueProvider><Shell /></IssueProvider></ProjectsProvider></FeatureProvider></LiveSync></WorkProvider>
}
