import { Lightbulb, LayoutGrid, Rows3, Boxes, Activity, LayoutDashboard, LifeBuoy, ListFilter, Zap, Archive, CalendarDays, GanttChart, ArrowRight, Columns3, FolderOpen, List, PanelsTopLeft, Plus, Search, Settings2, Package } from 'lucide-react'
import { lazy, useState } from 'react'
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom'
import { ChartNoAxesCombined, ListTree } from 'lucide-react'
import type { Project, ProjectDetail } from '../../../packages/contracts/src/types.js'
import { projectOrder, viewEnabled } from '../../../packages/contracts/src/navigation'
import { Loading } from './frame'
import { useText, useTitle } from './locale'
import { ChatInbox } from './ChatInbox'
import { ProjectList } from './IssueTable'
import { canReadTeam } from './organization'
import { FeatureGate, useFeature } from './features'
import { dashboardText } from './dashboard-text'
import { ReportButton } from './ReportButton'
import { Favorite, ProjectMark, templateHints, useCatalogLabel, useProjectByKey, useProjects, useProjectSearch } from './project-context'
import { ruleText } from './rule-text'
import { projectText } from './project-text'
import { boardRoute, hasProjectPermission, projectRoute } from './projects'
import { ProjectSections } from './ProjectSections'
import { ProjectSettings, ProjectTeam } from './ProjectSettings'
import { Avatar, Blank, More, Problem, SearchBox } from './ui'
import { ArchiveAction, ArchivedList } from './ProjectArchive'
import { useDebounced, useSite } from './work-context'
import { scheduleDay } from './view-dates'

const Assets = lazy(() => import('./Assets'))
const Ops = lazy(() => import('./Ops'))
const ServiceSettings = lazy(() => import('./ServiceSettings'))
const ServiceQueues = lazy(() => import('./ServiceQueues'))
const ProjectViews = lazy(() => import('./ProjectViews'))
const Rules = lazy(() => import('./Rules'))
const Releases = lazy(() => import('./Releases'))
const Board = lazy(() => import('./Board'))
const ProjectReports = lazy(() => import('./ProjectReports'))

export function CreateProjectButton() {
  const { create } = useProjects()
  const t = useText(projectText)
  return create && <button className="button" type="button" onClick={create}>
    <Plus size={16} aria-hidden />{t('newProject')}
  </button>
}

export function ProjectCard({ project, directory = false }: { project: Project; directory?: boolean }) {
  const { path } = useSite()
  const t = useText(projectText)
  const Heading = directory ? 'h2' : 'h3'
  return <article className="project-card" aria-label={project.name + ' · ' + project.key}>
    <div className="project-card-head">
      <ProjectMark project={project} />
      <div className="project-card-info">
        <Heading><Link className="truncate" to={path(projectRoute(project))} title={project.name}>{project.name}</Link></Heading>
        <span className="project-short">{project.key} · {t(project.kind)}</span>
      </div>
      {!directory && !project.archived_at && <Favorite item={project} kind="project" />}
    </div>
    {directory && <div className="directory-mode">{t(project.management_mode)}</div>}
    <div className="project-card-links">
      {directory && <Link to={path(projectRoute(project, 'summary'))} aria-label={t('summary') + ' · ' + project.key}>
        <PanelsTopLeft size={15} aria-hidden />{t('summary')}
      </Link>}
      {project.kind === 'DISCOVERY' && !project.archived_at && <FeatureGate module="DISCOVERY">
        <Link to={path('/discovery/' + project.key + '/list')} aria-label={t('ideas') + ' · ' + project.key}><Lightbulb size={15} aria-hidden />{t('ideas')}</Link>
      </FeatureGate>}
      <Link to={path(projectRoute(project, 'board'))} aria-label={t('board') + ' · ' + project.key}><Columns3 size={15} aria-hidden />{t('board')}</Link>
      <Link to={path(projectRoute(project, 'list'))} aria-label={t('list') + ' · ' + project.key}>
        <List size={15} aria-hidden />{t('list')}
      </Link>
    </div>
    {directory && !project.archived_at && <Favorite item={project} kind="project" />}
  </article>
}

export function NoProjects() {
  const t = useText(projectText)
  const { create } = useProjects()
  return <Blank title={t('empty')} icon={FolderOpen} hint={t(create ? 'emptyOwner' : 'emptyHint')}>
  </Blank>
}

export function Projects() {
  const t = useText(projectText)
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const term = query.trim()
  const debounced = useDebounced(term)
  const archived = params.get('archived') === 'true'
  const [cards, setCards] = useState(() => {
    try { return localStorage.getItem('kontur.projectLayout') === 'cards' } catch { return false }
  })
  function changeLayout(grid: boolean) {
    setCards(grid)
    try { localStorage.setItem('kontur.projectLayout', grid ? 'cards' : 'rows') } catch { /* Per-tab fallback. */ }
  }
  const waiting = !!term && term !== debounced
  const catalog = useProjectSearch(waiting ? '' : term, { archived, enabled: !waiting })
  const items = catalog.items
  function setQuery(value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set('q', value)
    else next.delete('q')
    setParams(next, { replace: true })
  }
  const title = t(archived ? 'archivedProjects' : 'allProjects')
  useTitle(title)
  return <section className="page projects-page">
    <header className="page-head"><h1>{title}</h1><CreateProjectButton /></header>
    <div className="directory-tools">
      <nav className="view-tabs" aria-label={t('projects')}>
        <Link className={'view-tab' + (!archived ? ' active' : '')} aria-current={!archived ? 'page' : undefined}
          to="?"><FolderOpen size={16} aria-hidden />{t('activeProjects')}</Link>
        <Link className={'view-tab' + (archived ? ' active' : '')} aria-current={archived ? 'page' : undefined}
          to="?archived=true"><Archive size={16} aria-hidden />{t('archivedProjects')}</Link>
      </nav>
      <div className="directory-options">
        <SearchBox value={query} maxLength={160} onChange={setQuery} label={t('projectSearch')}
          placeholder={t('nameOrKey')} clear={t('clearSearch')} />
        <div role="group" className="directory-display" aria-label={t('projectLayout')}>
          <button type="button" className="icon-button" aria-label={t('rows')} title={t('rows')}
            aria-pressed={!cards} onClick={() => changeLayout(false)}><Rows3 size={17} aria-hidden /></button>
          <button type="button" className="icon-button" aria-label={t('cards')} title={t('cards')}
            aria-pressed={cards} onClick={() => changeLayout(true)}><LayoutGrid size={17} aria-hidden /></button>
        </div>
      </div>
    </div>
    {(waiting || catalog.isPending) && <Loading />}
    {!waiting && catalog.isError && <Problem reason={catalog.error} retry={() => void catalog.refetch()} />}
    {!waiting && catalog.isSuccess && <>
      {!items.length && (term
        ? <Blank title={t('matches')} icon={Search} hint={t('matchesHint')}>
          <button type="button" className="button" onClick={() => setQuery('')}>{t('clearSearch')}</button>
        </Blank> : archived ? <Blank title={t('archiveEmpty')} icon={Archive} /> : <NoProjects />)}
      <div className={'project-cards ' + (cards ? 'directory-grid' : 'directory-rows')}>
        {items.map(item => <ProjectCard key={item.id} project={item} directory />)}
      </div>
      <More list={catalog} />
    </>}
  </section>
}

function Summary({ project }: { project: ProjectDetail }) {
  const t = useText(projectText)
  const panel = useText(dashboardText)
  const { path, tenant } = useSite()
  const label = useCatalogLabel()
  return <div className="settings-view summary-details">
    <section className="project-section">
      <header><h2>{t('workflow')}</h2><span className="badge">{t(project.template)}</span></header>
      <p className="small muted">{t(project.management_mode)} · {t('revision')} {project.scheme_revision}</p>
      {project.scheme_revision === 1 && <p className="small muted">{t(templateHints[project.template])}</p>}
      <div className="workflow-row">
        {project.statuses.map((status, index) => <span className="workflow-step" key={status.id}>
          {project.template === 'STANDARD' && index > 0 && <ArrowRight size={15} aria-hidden />}
          <span className={'badge ' + (status.category === 'DONE' ? 'positive' : status.category === 'TODO' ? '' : 'blue')}>
            {label(status)}
          </span>
        </span>)}
      </div>
      <dl className="profile-data">
        <dt>{t('projectKey')}</dt><dd>{project.key}</dd>
        <dt>{t('kind')}</dt><dd>{t(project.kind)}</dd>
        <dt>{t('types')}</dt><dd>{project.types.map(label).join(' · ')}</dd>
        <dt>{t('priorities')}</dt><dd>{project.priorities.map(label).join(' · ')}</dd>
      </dl>
      <FeatureGate module="REPORTS"><div className="actions">
        <ReportButton kind="PROJECT" id={project.id} name={project.name}/>
        {tenant.role !== 'customer' && <Link className="button" to={path('/dashboards?project_id=' + project.id)}>
          <LayoutDashboard size={16} aria-hidden />{panel('dashboard')}
        </Link>}
      </div></FeatureGate>
    </section>
    <ProjectTeam project={project} />
  </div>
}

export function ProjectPage() {
  const t = useText(projectText)
  const flow = useText(ruleText)
  const rulesEnabled = useFeature('AUTOMATION')
  const assetsEnabled = useFeature('ASSETS')
  const serviceEnabled = useFeature('SERVICE')
  const discovery = useFeature('DISCOVERY')
  const reports = useFeature('REPORTS')
  const [selection, setSelection] = useState<{ id: string; backlog: boolean }>()
  const { session, tenant } = useSite()
  const { key = '', view = 'summary' } = useParams()
  const [params] = useSearchParams()
  const focus = view === 'calendar' || view === 'timeline' ? scheduleDay(params.get('date')) : null
  const { path } = useSite()
  const { project, reason, retry } = useProjectByKey(key)
  useTitle(project ? project.name + ' · ' + project.key : t('project'))
  if (reason) return <div className="page"><Problem reason={reason} retry={retry} /></div>
  if (!project) return <div className="page"><Loading /></div>
  const inBoard = view === 'board' || view === 'backlog'
  const boardId = (inBoard && params.get('board_id')) || project.board_id
  const primary = boardId === project.board_id
  const backlog = !project.archived_at && (primary
    ? !!(project.backlog_enabled ?? project.board_kind === 'SCRUM')
    : selection?.id === boardId && selection.backlog)
  if (view === 'board' && params.get('view') === 'BACKLOG') {
    return <Navigate replace to={path(boardRoute(project, params, 'backlog'))} />
  }
  const destination = (name: string) => {
    if (inBoard && (name === 'board' || name === 'backlog')) {
      return path(boardRoute(project, params, name, view === 'board' ? params.get('sprint_id') ?? undefined : undefined))
    }
    return path(projectRoute(project, name) + (focus && (name === 'calendar' || name === 'timeline') ? '?date=' + focus : ''))
  }
  const viewKey = project.id + view + (params.get('view_id') ?? '')
  const configure = hasProjectPermission(project, 'project.configure')
  const automation = rulesEnabled && hasProjectPermission(project,'automation.manage')
  const role = project.members.find(member => member.id === session.user.id)?.role
  const registry = !project.archived_at && canReadTeam(tenant.role)
  const operations = project.kind === 'SERVICE' && !project.archived_at && canReadTeam(tenant.role)
  const support = project.kind === 'SERVICE' && !project.archived_at && (role === 'agent' || role === 'project_admin')
  const icons = { summary: PanelsTopLeft, board: Columns3, list: List, releases: Package, calendar: CalendarDays, timeline: GanttChart, backlog: ListTree, reports: ChartNoAxesCombined }
  const sections = [
    ...projectOrder(project.settings.tabs)
      .filter(v => viewEnabled(v, { backlog, reports: reports && !project.archived_at }))
      .filter(v => !project.archived_at || (v !== 'timeline' && v !== 'calendar'))
      .map(view => ({ view, icon: icons[view] })),
    ...(support && serviceEnabled ? [{ view: 'queues', icon: ListFilter }, { view: 'service', icon: LifeBuoy }] as const : []),
    ...(registry && assetsEnabled ? [{ view: 'assets', icon: Boxes }] as const : []),
    ...(operations && serviceEnabled ? [{ view: 'ops', icon: Activity }] as const : []),
    ...(automation ? [{ view: 'automation', icon: Zap } as const] : []),
    ...(configure ? [{ view: 'settings', icon: Settings2 } as const] : []),
  ] as const
  return <div className={'page project-page view-' + view + (view === 'backlog' ? ' view-board' : '')}>
    <header className="page-head project-head">
      <div className="project-title"><ProjectMark project={project} size="large" />
        <h1>{project.name}</h1>{!project.archived_at && <Favorite item={project} kind="project" />}
      </div>
      {!project.archived_at && hasProjectPermission(project, 'issue.create') && <FeatureGate module="INTEGRATIONS"><ChatInbox key={project.id} project={project} /></FeatureGate>}
      <div className="team-faces" aria-label={t('projectMembers')}>
        {project.members.slice(0, 5).map((person) => <span key={person.id} title={person.name}>
          <Avatar size="small" name={person.name} id={person.id} />
        </span>)}
        {project.members.length > 5 && <span className="avatar avatar-small">+{project.members.length - 5}</span>}
      </div>
    </header>
    {project.archived_at && <div className="archive-banner">
      <span><Archive size={16} aria-hidden />{t('readOnly')}</span>
      {project.can_restore && <ArchiveAction project={project} />}
    </div>}
    <ProjectSections key={project.id} active={view} items={[
      ...(project.kind === 'DISCOVERY' && registry && discovery
        ? [{ id: 'ideas', icon: Lightbulb, label: t('ideas'), to: path('/discovery/' + project.key + '/list') }]
        : []),
      ...sections.map(({ view: name, icon }) => ({
        id: name, icon, to: destination(name), label: name === 'automation' ? flow(name) : t(name),
      })),
    ]} />
    {project.archived_at && (view === 'summary' || view === 'settings') ? <Summary project={project} />
      : view === 'summary' ? <ProjectViews key={viewKey} project={project} kind="SUMMARY"><Summary project={project} /></ProjectViews>
      : view === 'releases' ? <Releases key={project.id} project={project} />
      : view === 'backlog' && (project.archived_at || (primary && !backlog)) ? <section className="project-section">
          <h2>{t('noBacklog')}</h2>
          <Link className="button" to={destination('board')}>{t('openBoard')}</Link>
        </section>
      : inBoard ? <Board project={project} backlog={view === 'backlog'} onLayout={setSelection} />
      : view === 'reports' && !project.archived_at ? <FeatureGate module="REPORTS" route><ProjectReports key={project.id} project={project} /></FeatureGate>
      : view === 'list' && project.archived_at ? <ArchivedList project={project} />
      : view === 'list' ? <ProjectViews key={viewKey} project={project} kind="LIST"><ProjectList project={project} /></ProjectViews>
      : (view === 'calendar'||view === 'timeline') && !project.archived_at ? <ProjectViews key={viewKey} project={project} kind={view === 'calendar'?'CALENDAR':'TIMELINE'} />
      : view === 'assets' ? <FeatureGate module="ASSETS" route>{registry ? <Assets key={project.id} project={project} /> : <Problem reason={{ status: 403 }} />}</FeatureGate>
      : view === 'ops' ? <FeatureGate module="SERVICE" route>{operations ? <Ops key={project.id} project={project} /> : <Problem reason={{ status: 403 }} />}</FeatureGate>
      : view === 'service' || view === 'queues' ? <FeatureGate module="SERVICE" route>{!support ? <Problem reason={{ status: 403 }} /> : view === 'queues' ? <ServiceQueues key={project.id} project={project} /> : <ServiceSettings key={project.id} project={project} />}</FeatureGate>
      : view === 'automation' ? <FeatureGate module="AUTOMATION" route>{automation ? <Rules key={project.id} project={project} /> : <Problem reason={{ status: 403 }} />}</FeatureGate>
      : view === 'settings' && configure ? <ProjectSettings project={project} />
      : <Problem reason={{ status: view === 'settings' ? 403 : 404 }} />}
  </div>
}
