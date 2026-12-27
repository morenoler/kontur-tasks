import { useQuery } from '@tanstack/react-query'
import { ArrowRight, CalendarDays, Check, ChevronDown, CircleCheckBig, Plus, Star } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import type { Home as HomeData, Issue, IssueRef, Project } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { IssueLink, useIssues } from './issue-context'
import { todayAt } from './issue-model'
import { issueText } from './issue-text'
import { Due, FlagMark, MoveButton, Priority, TypeIcon } from './IssueParts'
import { useLocale, useText, useTitle } from './locale'
import { Favorite, useProjects } from './project-context'
import { projectText } from './project-text'
import { CreateProjectButton, NoProjects, ProjectCard } from './ProjectPages'
import { hasProjectPermission } from './projects'
import { searchText } from './search-text'
import { teamText } from './team-text'
import { Blank, Dropdown, Problem } from './ui'
import { useSite } from './work-context'
import './styles/home.css'

function ProjectStrip({ title, projects }: { title: string; projects: Project[] }) {
  const { path } = useSite()
  const t = useText(projectText)
  return <section className="home-projects">
    <header className="home-section-head">
      <h2>{title}</h2>
      <Link to={path('/projects')}>{t('allProjects')}<ArrowRight size={15} aria-hidden /></Link>
    </header>
    <div className="project-cards">
      {projects.map((project) => <ProjectCard key={project.id} project={project} />)}
    </div>
  </section>
}

function Assigned({ items, filtered, reset }: { items: Issue[]; filtered: boolean; reset: () => void }) {
  const t = useText(searchText)
  const task = useText(issueText)
  const { create } = useIssues()
  const catalog = useProjects()
  const { path } = useSite()
  if (!items.length) return <Blank title={t(filtered ? 'noUnfinished' : 'assignedEmpty')} icon={CircleCheckBig}
    hint={filtered ? t('matchesHint') : t('assignedHint')}>
    {filtered ? <button className="button" type="button" onClick={reset}>{t('reset')}</button>
      : create ? <button className="button" type="button" onClick={() => create()}>
        <Plus size={16} aria-hidden />{task('newIssue')}
      </button> : <Link className="button" to={path('/search')}>{t('allIssues')}</Link>}
  </Blank>
  return <table className="home-table" aria-label={t('assigned')}>
    <thead><tr>
      <th scope="col">{t('summary')}</th><th scope="col">{t('status')}</th>
      <th scope="col">{t('priority')}</th><th scope="col">{t('due')}</th>
    </tr></thead>
    <tbody>{items.map((issue) => {
      const project = catalog.items.find((item) => item.id === issue.project_id)
      return <tr key={issue.id}>
        <td>
          <IssueLink className="home-issue" issueKey={issue.key}>
            <TypeIcon type={issue.type} />
            <span className="issue-key">{issue.key}</span>
            <span className="home-summary">{issue.summary}</span>
            {issue.flagged && <FlagMark />}
          </IssueLink>
        </td>
        <td><MoveButton issue={issue} allowed={hasProjectPermission(project, 'issue.transition')} /></td>
        <td><Priority priority={issue.priority} /></td>
        <td><Due value={issue.due_date} /></td>
      </tr>
    })}</tbody>
  </table>
}

function Favorites({ items }: { items: IssueRef[] }) {
  const t = useText(projectText)
  const { path } = useSite()
  return items.length ? <div className="home-pinned">{items.map((issue) => (
    <div className="pinned-row" key={issue.id}>
      <IssueLink className="home-issue" issueKey={issue.key}>
        <span className="issue-key">{issue.key}</span><span className="home-summary">{issue.summary}</span>
      </IssueLink>
      <Favorite item={{ id: issue.id, favorite: true }} kind="issue" />
    </div>
  ))}</div> : <Blank icon={Star} title={t('noFavorites')} hint={t('favoriteHint')}>
    <Link className="button" to={path('/projects')}>{t('browse')}</Link>
  </Blank>
}

export default function Home() {
  const { api, session, key } = useSite()
  const { locale } = useLocale()
  const catalog = useProjects()
  const team = useText(teamText)
  const projects = useText(projectText)
  const t = useText(searchText)
  const [params, setParams] = useSearchParams()
  const starred = params.get('tab') === 'favorites'
  const due = params.get('due')
  const period = due === 'today' || due === 'overdue' ? due : 'all'
  const today = todayAt(session.user.timezone)
  const date = new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-GB', {
    day: 'numeric', month: 'long', weekday: 'long', timeZone: session.user.timezone,
  }).format(new Date())
  const home = useQuery({ queryKey: [...key, '/home'], queryFn: ({ signal }) => api.request<HomeData>('/home', { signal }) })
  useTitle(team('greeting'))
  const items = home.data?.issues ?? []
  const active = period === 'all' ? items : items.filter((issue) =>
    issue.due_date && (period === 'today' ? issue.due_date === today : issue.due_date < today))
  const recent = home.data?.recent_projects ?? []
  const favorites = home.data?.favorites
  const featured = starred ? favorites?.projects ?? [] : (recent.length ? recent : catalog.items).slice(0, 3)
  function showDue(value: string) { setParams(value === 'all' ? {} : { due: value }, { replace: true }) }
  return <div className="page home">
    <header className="page-head">
      <h1>{team('greeting')}</h1>
      <div className="home-actions">
        <time dateTime={today} className="home-date"><CalendarDays size={16} aria-hidden /><span>{date}</span></time>
        <CreateProjectButton />
      </div>
    </header>
    {(home.isPending || catalog.isPending) && <Loading />}
    {home.isError && <Problem reason={home.error} retry={() => void home.refetch()} />}
    {catalog.isError && <Problem reason={catalog.error} retry={() => void catalog.refetch()} />}
    {catalog.isSuccess && (!catalog.items.length ? <NoProjects /> : <>
      {!home.isPending && featured.length > 0 && <ProjectStrip projects={featured}
        title={projects(starred ? 'favorites' : recent.length ? 'recent' : 'projects')} />}
      {home.isSuccess && <section className="home-work">
        <div className="home-section-head">
          <div className="view-tabs">
            <button type="button" className={'view-tab' + (!starred ? ' active' : '')} aria-pressed={!starred}
              onClick={() => setParams({})}>
              {t('assigned')}<span className="tab-count">{items.length.toLocaleString(locale)}</span>
            </button>
            <button type="button" className={'view-tab' + (starred ? ' active' : '')} aria-pressed={starred}
              onClick={() => setParams({ tab: 'favorites' })}>
              <Star size={16} aria-hidden />{projects('favorites')}
            </button>
          </div>
          {!starred && <Dropdown buttonClass="button compact plain" label={t('dueFilter')} trigger={<>
            <CalendarDays size={15} aria-hidden />{t(period === 'all' ? 'dueFilter' : period)}<ChevronDown size={14} aria-hidden />
          </>}>
            {(close) => (['all', 'today', 'overdue'] as const).map((value) => (
              <button type="button" className="menu-item" key={value} onClick={() => { showDue(value); close() }}>
                {t(value)}{value === period && <Check size={15} aria-hidden />}
              </button>
            ))}
          </Dropdown>}
        </div>
        {starred ? <Favorites items={favorites?.issues ?? []} /> :
          <Assigned items={active} filtered={period !== 'all'} reset={() => showDue('all')} />}
      </section>}
    </>)}
  </div>
}
