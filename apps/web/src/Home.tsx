import { useQuery } from '@tanstack/react-query'
import {
  CalendarDays, Check, ChevronDown, ChevronRight, Columns3, Filter, History, ListChecks, MessageSquare, Plus, Search,
  Star, TimerReset, X,
} from 'lucide-react'
import { useRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { Home as HomeData, Issue, IssueRef, Project } from '../../../packages/contracts/src/types.js'
import { DueCalendar } from './DueCalendar'
import { Loading } from './frame'
import { duePeriod, matchesDue } from './home-dates'
import { homeText } from './home-text'
import { IssueLink, useIssues } from './issue-context'
import { todayAt } from './issue-model'
import { issueText } from './issue-text'
import { Due, FlagMark, MoveButton, Priority, TypeIcon } from './IssueParts'
import { useLocale, useText, useTitle } from './locale'
import { Favorite, useProjects } from './project-context'
import { projectText } from './project-text'
import { CreateProjectButton, NoProjects, ProjectCard } from './ProjectPages'
import { formatDate, hasProjectPermission, projectRoute } from './projects'
import { searchText } from './search-text'
import { teamText } from './team-text'
import { Blank, Dropdown, Problem } from './ui'
import { dayLabel, scheduleDay } from './view-dates'
import { useSite } from './work-context'
import './styles/home.css'

function ProjectStrip({ title, projects }: { title: string; projects: Project[] }) {
  const { path } = useSite()
  const t = useText(projectText)
  const copy = useText(homeText)
  return <section className="home-projects">
    <header className="home-section-head">
      <h2>{title}</h2>
      <Link to={path('/projects')} aria-label={t('allProjects')}>
        {copy('seeAll')}<ChevronRight size={15} aria-hidden />
      </Link>
    </header>
    <div className="project-cards">
      {projects.map((project) => <ProjectCard key={project.id} project={project} />)}
    </div>
    <CreateProjectButton />
  </section>
}

function Assigned({ items, filtered, reset }: { items: Issue[]; filtered: boolean; reset: () => void }) {
  const t = useText(searchText)
  const task = useText(issueText)
  const copy = useText(homeText)
  const { create } = useIssues()
  const catalog = useProjects()
  const { path } = useSite()
  if (!items.length) return <div className="assigned-empty">
    <img src="/glider.svg" width="166" height="92" alt="" />
    <h2>{t(filtered ? 'noUnfinished' : 'assignedEmpty')}</h2>
    <p>{filtered ? copy('clearHint') : t('assignedHint')}</p>
    {filtered ? <button className="button" type="button" onClick={reset}>{t('reset')}</button>
      : create ? <button className="button" type="button" onClick={() => create()}>
        <Plus size={16} aria-hidden />{task('newIssue')}
      </button> : <Link className="button" to={path('/search')}>{t('allIssues')}</Link>}
  </div>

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
            <span className="home-key">
              <TypeIcon type={issue.type} />
              <span className="issue-key">{issue.key}</span>
              {issue.flagged && <FlagMark />}
            </span>
            <span className="home-summary">{issue.summary}</span>
          </IssueLink>
        </td>
        <td><MoveButton issue={issue} allowed={hasProjectPermission(project, 'issue.transition')} /></td>
        <td><Priority priority={issue.priority} /></td>
        <td><Due value={issue.due_date} /></td>
      </tr>
    })}</tbody>
  </table>
}

function Activity({ home }: { home: HomeData }) {
  const t = useText(projectText)
  const copy = useText(homeText)
  const search = useText(searchText)
  const { locale } = useLocale()
  const { session, path } = useSite()
  const groups = [
    ['recentlyOpened', History, home.recent_issues],
    ['discussions', MessageSquare, home.discussions],
    ['recommendations', TimerReset, home.recommendations],
  ] as const
  if (groups.every(([, , entries]) => !entries.length)) {
    return <section className="activity-empty">
      <History size={21} aria-hidden />
      <div>
        <h2>{copy('activity')}</h2>
        <p>{copy('activityHint')}</p>
      </div>
      <Link to={path('/search')}><Search size={16} aria-hidden />{search('allIssues')}</Link>
    </section>
  }
  return <div className="home-activity">
    {groups.map(([name, Icon, entries]) => entries.length > 0 && <section key={name} aria-label={t(name)}>
      <h2><Icon size={17} aria-hidden />{t(name)}</h2>
      {name === 'recommendations' && <p className="small muted">{t('recommendedFrom')}</p>}
      {entries.map((item: IssueRef & { commented_at?: string }) =>
        <IssueLink key={item.id} issueKey={item.key} title={item.summary} className="activity-item">
          <span className="issue-key">{item.key}</span>
          {item.commented_at && <time className="muted" dateTime={item.commented_at}>
            {formatDate(item.commented_at, locale, session.user.timezone, true)}
          </time>}
          <span className="truncate">{item.summary}</span>
        </IssueLink>)}
    </section>)}
  </div>
}

function Favorites({ data }: { data: HomeData['favorites'] }) {
  const t = useText(projectText)
  const { path } = useSite()
  const { issues, boards, filters } = data
  return issues.length || boards.length || filters.length || data.projects.length ? <div className="home-pinned">
    {data.projects.length > 0 && <div className="project-cards">
      <h2 className="sr-only">{t('projects')}</h2>
      {data.projects.map(project => <ProjectCard project={project} key={project.id} />)}
    </div>}
    {boards.map(board => <div key={board.id} className="pinned-row">
      <Link className="home-issue" to={path(projectRoute({key: board.project_key, board_id: board.id}, 'board'))}>
        <Columns3 size={16} aria-hidden /><span className="issue-key">{board.project_key}</span>
        <span className="home-summary">{board.name}</span>
      </Link>
      <Favorite item={{ id: board.id, favorite: true }} kind="board" />
    </div>)}
    {filters.map(filter => <div key={filter.id} className="pinned-row">
      <Link className="home-issue" to={path('/search?filter_id=' + encodeURIComponent(filter.id))}>
        <Filter size={16} aria-hidden /><span className="home-summary">{filter.name}</span>
      </Link>
      <Favorite item={{ id: filter.id, favorite: true }} kind="filter" />
    </div>)}
    {issues.map((issue) => (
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
  const copy = useText(homeText)
  const [params, setParams] = useSearchParams()
  const starred = params.get('tab') === 'favorites'
  const period = duePeriod(params.get('due'))
  const today = todayAt(session.user.timezone)
  const selected = period === 'today' ? today : scheduleDay(period)
  const lang = locale === 'ru' ? 'ru-RU' : 'en-GB'
  const date = dayLabel(today, lang, { day: 'numeric', month: 'long', weekday: 'long' })
  const filter = period === 'all' ? t('dueFilter') : period === 'today' || period === 'overdue'
    ? t(period) : dayLabel(period, lang, { day: 'numeric', month: 'short', year: 'numeric' })
  const home = useQuery({ queryKey: [...key, '/home'], refetchOnMount: 'always',
    queryFn: ({ signal }) => api.request<HomeData>('/home', { signal }) })
  useTitle(team('greeting'))
  const items = home.data?.issues ?? []
  const active = items.filter(issue => matchesDue(issue.due_date, period, today))
  const recent = home.data?.recent_projects ?? []
  const featured = (recent.length ? recent : catalog.items).slice(0, 3)
  const list = useRef<HTMLButtonElement>(null)
  const side = useRef<HTMLDivElement>(null)

  function showDue(value: string) {
    setParams(value === 'all' ? {} : { due: value }, { replace: true })
  }

  function showList() {
    list.current?.focus({ preventScroll: true })
    list.current?.closest('main')?.scrollTo({ top: 0 })
  }

  function chooseDay(value: string) {
    showDue(value)
    const tab = list.current
    if (tab && tab.getBoundingClientRect().top < (tab.closest('main')?.getBoundingClientRect().top ?? 0)) {
      showList()
    }
  }

  function focusCalendar() {
    const day = side.current?.querySelector<HTMLButtonElement>('[data-day][tabindex="0"]')
    day?.focus({ preventScroll: true })
    day?.closest('section')?.scrollIntoView({ block: 'nearest' })
    day?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  return <div className="page home ts-worktop">
    <header className="home-head">
      <img src="/horizon.svg" width="1600" height="220" alt="" data-drawn="" />
      <h1 className="ts-title">{team('greeting')}</h1>
      <time dateTime={today} className="home-date"><CalendarDays size={16} aria-hidden /><span>{date}</span></time>
    </header>
    {(home.isPending || catalog.isPending) && <Loading />}
    {home.isError && <Problem reason={home.error} retry={() => void home.refetch()} />}
    {catalog.isError && <Problem reason={catalog.error} retry={() => void catalog.refetch()} />}
    {catalog.isSuccess && (!catalog.items.length && !(starred && home.data?.favorites.filters.length) ?
      <div className="home-start"><NoProjects /><CreateProjectButton /></div> :
      <div className="home-layout">
        {home.isSuccess && <section className="home-work" aria-label={starred ? projects('favorites') : t('assigned')}>
          <div className="home-section-head">
            <div className="view-tabs">
              <button type="button" ref={list} className={'view-tab' + (!starred ? ' active' : '')}
                aria-pressed={!starred} onClick={() => setParams({})}>
                <ListChecks size={17} aria-hidden />{t('assigned')}
                <span className="tab-count" aria-live="polite">
                  {(starred ? items : active).length.toLocaleString(locale)}
                </span>
              </button>
              <button type="button" className={'view-tab' + (starred ? ' active' : '')} aria-pressed={starred}
                onClick={() => setParams({ tab: 'favorites' })}>
                <Star size={16} aria-hidden />{projects('favorites')}
              </button>
            </div>
            {!starred && <div className={'due-tools' + (period === 'all' ? ' unfiltered' : '')}>
              {period !== 'all' && <button className="icon-button" type="button" aria-label={copy('clearDay')}
                title={copy('clearDay')} onClick={() => { showDue('all'); showList() }}>
                <X size={15} aria-hidden />
              </button>}
              <Dropdown buttonClass={'button compact' + (period === 'all' ? ' plain' : ' day-selected')}
                label={period === 'all' ? filter : t('dueFilter') + ' · ' + filter} trigger={<>
                  <CalendarDays size={15} aria-hidden /><span>{filter}</span><ChevronDown size={14} aria-hidden />
                </>}>
                {(close) => <>
                  {(['all', 'today', 'overdue'] as const).map(value =>
                    <button type="button" className="menu-item" key={value} aria-pressed={value === period}
                      onClick={() => { showDue(value); close() }}>
                      {t(value)}{value === period && <Check size={15} aria-hidden />}
                    </button>)}
                  <hr />
                  <button className="menu-item" type="button" onClick={() => { close(); focusCalendar() }}>
                    <CalendarDays size={16} aria-hidden />{copy('chooseDay')}
                  </button>
                </>}
              </Dropdown>
            </div>}
          </div>
          {starred ? <Favorites data={home.data.favorites} /> : <>
            {items.length >= 50 && <p className="home-limit">{copy('limit')}</p>}
            <Assigned items={active} filtered={period !== 'all'} reset={() => { showDue('all'); showList() }} />
          </>}
        </section>}
        {(!starred || !home.isSuccess) && <div className="home-side" ref={side}>
          {featured.length > 0 && <ProjectStrip projects={featured} title={projects(recent.length ? 'recent' : 'projects')} />}
          {home.isSuccess && <DueCalendar issues={items} selected={selected} today={today} choose={chooseDay} />}
        </div>}
        {home.isSuccess && !starred && <Activity home={home.data} />}
      </div>)}
  </div>
}
