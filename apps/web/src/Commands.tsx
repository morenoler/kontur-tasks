import {
  ArrowRight, BookOpen, CalendarDays, GanttChart, Package, Columns3, FolderOpen, FolderPlus, History, House, Keyboard, List,
  LoaderCircle, PanelsTopLeft, Plus, Search, SearchX, X,
  Settings2, Star, UserRound, Users, UsersRound, ChartNoAxesCombined, ListTree, type LucideIcon,
} from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { commandMatch, commandsText, projectTerm, sectionAllowed, type Section } from './command-model'
import { useIssues } from './issue-context'
import { useFeature } from './features'
import type { FeatureProfile } from '../../../packages/contracts/src/features.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { issueText } from './issue-text'
import { useText } from './locale'
import { useCommandProjects, useProjectSearch } from './project-context'
import { projectText } from './project-text'
import { hasProjectPermission, projectRoute } from './projects'
import { searchText } from './search-text'
import { useIdentity } from './session'
import { teamText } from './team-text'
import { Dialog, More, Problem } from './ui'
import { useDebounced, useInvalidate, useSite } from './work-context'
import './styles/commands.css'

type Props = { panel: 'palette' | 'help'; setPanel: (panel: 'help' | 'palette') => void; close: () => void }
type Entry = {
  label: string
  icon: LucideIcon
  action: () => void
  scope?: { projectId: string; permission: string; view?: string } | { section: Section } | { organization: string }
  detail?: string
  shortDetail?: string
  keys?: string
}

export default function Commands({ panel, setPanel, close }: Props) {
  const t = useText(commandsText)
  const team = useText(teamText)
  const projects = useText(projectText)
  const issues = useText(issueText)
  const search = useText(searchText)
  const { tenant, session, path, api } = useSite()
  const reports = useFeature('REPORTS')
  const { refresh } = useIdentity()
  const invalidate = useInvalidate()
  const catalog = useCommandProjects()
  const { create } = useIssues()
  const { target } = catalog
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>()
  const active = useRef<AbortController | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const id = useId()
  const go = (route: string) => () => navigate(path(route))
  const entries: Entry[] = []
  if (target && create) entries.push({
    label: issues('newIssue'), icon: Plus, keys: 'C', action: () => create({ projectId: target.id }),
    scope: { projectId: target.id, permission: 'issue.create' },
  })
  if (catalog.create) entries.push({
    label: projects('newProject'), icon: FolderPlus, action: catalog.create, scope: { organization: 'project.create' },
  })
  entries.push(
    { label: team('greeting'), icon: House, action: go('/home') },
    { label: search('search'), icon: Search, action: go('/search') },
    { label: projects('favorites'), icon: Star, action: go('/home?tab=favorites') },
    { label: projects('allProjects'), icon: FolderOpen, action: go('/projects') },
    { label: team('profile'), icon: UserRound, action: go('/profile') },
  )
  const sections = [
    ['jobs',team('jobs'),List],
    ['members', team('people'), Users], ['groups', team('groups'), UsersRound], ['catalogs', team('catalogs'), BookOpen], ['audit', team('audit'), History],
  ] as const
  for (const [section, label, icon] of sections) {
    if (sectionAllowed(section, tenant.role)) entries.push({
      label, icon, scope: { section }, action: go('/admin/' + section),
    })
  }
  entries.push({ label: t('help'), icon: Keyboard, keys: '?', action: () => setPanel('help') })
  const views = [['summary', PanelsTopLeft], ['board', Columns3], ['backlog', ListTree], ['list', List], ['calendar', CalendarDays], ['timeline', GanttChart], ['releases', Package], ['reports', ChartNoAxesCombined], ['settings', Settings2]] as const
  const term = catalog.hasNextPage ? projectTerm(query, views.map(([view]) => projects(view))) : ''
  const remote = !!term && term.length <= 160
  const debounced = useDebounced(remote ? term : '')
  const enabled = remote && term === debounced
  const found = useProjectSearch(debounced, { enabled, limit: 25 })
  const searching = remote && (!enabled || found.isPending)
  const visible = new Map(catalog.items.map(item => [item.id, item]))
  if (enabled && found.isSuccess) for (const project of found.items) visible.set(project.id, project)
  for (const project of visible.values()) {
    for (const [view, icon] of views) {
      const permission = view === 'settings' ? 'project.configure' : 'project.view'
      if ((view === 'backlog' && !project.backlog_enabled) || (view === 'reports' && !reports)) continue
      if (!hasProjectPermission(project, permission)) continue
      entries.push({
        label: projects(view), detail: project.key + ' · ' + project.name, icon,
        shortDetail: project.key === project.name ? project.key : undefined,
        action: go(projectRoute(project, view)), scope: { projectId: project.id, permission, view },
      })
    }
  }
  const choices = entries.filter(item => commandMatch(item.label + ' ' + (item.detail ?? ''), query))
  const selected = Math.max(0, Math.min(choices.length - 1, index))
  const optionId = id + '-' + selected
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => { document.getElementById(optionId)?.scrollIntoView({ block: 'nearest' }) }, [optionId, query])

  async function execute(entry?: Entry) {
    if (!entry || active.current) return
    const request = new AbortController()
    active.current = request
    setPending(true)
    setError(undefined)
    try {
      const scope = entry.scope
      let allowed = true
      if (scope && !('section' in scope)) {
        const project = 'projectId' in scope
        const url = project ? '/permissions?project_id=' + scope.projectId : '/organization/permissions'
        const result = await api.request<{ permissions: string[] }>(url, { signal: request.signal })
        allowed = result.permissions.includes(project ? scope.permission : scope.organization)
        if (allowed && project && scope.view === 'reports') {
          const profile = await api.request<FeatureProfile>('/features', { signal: request.signal })
          allowed = profile.modules.includes('REPORTS')
        }
        if (allowed && project && scope.view === 'backlog') {
          const detail = await api.request<ProjectDetail>('/projects/' + scope.projectId, { signal: request.signal })
          allowed = !!detail.backlog_enabled
        }
      } else if (scope) {
        const latest = await refresh()
        const current = latest?.tenants.find(item => item.id === tenant.id)
        allowed = !!current && latest?.user.id === session.user.id && sectionAllowed(scope.section, current.role)
      }
      if (request.signal.aborted) return
      if (!allowed) {
        void invalidate('/projects', '/organization/permissions', '/features')
        setError({ status: 403 })
        return
      }
      close()
      entry.action()
    } catch (reason) {
      if (!request.signal.aborted) setError(reason)
    } finally {
      active.current = null
      if (!request.signal.aborted) setPending(false)
    }
  }

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) void execute(choices[selected])
    } else if (choices.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      setIndex((selected + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length)
    }
  }

  if (panel === 'help') return <Dialog key="help" className="shortcuts-dialog" title={t('help')} onClose={close}>
    <p className="small muted">{t('use')}</p>
    <dl className="shortcut-list">
      <div>
        <dt>{t('palette')}</dt>
        <dd>
          <span><kbd>Ctrl</kbd> + <kbd>K</kbd></span>
          <span><kbd>⌘</kbd> + <kbd>K</kbd></span>
        </dd>
      </div>
      {[[search('quickSearch'), '/'], [t('help'), '?'],
        ...(create ? [[issues('newIssue'), 'C']] : []), [t('dismiss'), 'Esc']].map(([label, key]) =>
          <div key={key}><dt>{label}</dt><dd><kbd>{key}</kbd></dd></div>)}
    </dl>
    <div className="dialog-actions">
      <button className="button primary ts-button" type="button" onClick={() => setPanel('palette')}>
        {t('palette')}<ArrowRight size={16} aria-hidden />
      </button>
    </div>
  </Dialog>

  function edit(value: string) {
    setQuery(value)
    setIndex(0)
    setError(undefined)
  }
  return <Dialog key="palette" title={t('palette')} onClose={close} className="command-dialog">
    <div className="searchbox">
      <Search size={18} aria-hidden />
      <input type="text" ref={field} role="combobox" autoComplete="off" data-focus className="control"
        placeholder={t('find')} aria-label={t('find')} aria-expanded aria-controls={id}
        aria-autocomplete="list" aria-activedescendant={choices.length ? optionId : undefined}
        onKeyDown={keys} value={query} onChange={event => edit(event.target.value)} />
      {query && <button className="icon-button" type="button" aria-label={search('clearSearch')}
        title={search('clearSearch')} disabled={pending} onClick={() => { edit(''); field.current?.focus() }}>
        <X size={16} aria-hidden />
      </button>}
    </div>
    {!!error && <Problem reason={error} />}
    <div className="command-options" id={id} role="listbox" aria-label={t('palette')} aria-busy={pending || searching}>
      {choices.map(({ label, detail, shortDetail, icon: Icon, keys }, i) => <button type="button" role="option"
        key={label + (detail ?? '')} id={id + '-' + i} aria-selected={i === selected} tabIndex={-1} disabled={pending}
        onMouseDown={event => event.preventDefault()} onClick={() => { setIndex(i); void execute(choices[i]) }}>
        {pending && i === selected ? <LoaderCircle aria-hidden size={17} className="spin" /> : <Icon aria-hidden size={17} />}
        <span className="command-label">{label}</span>
        {detail && <span className="command-detail truncate muted" title={shortDetail ?? detail} data-short={!!shortDetail}>
          {shortDetail ?? detail}
        </span>}
        {keys && <kbd>{keys}</kbd>}
      </button>)}
    </div>
    {searching && <p className="command-loading muted small" role="status">
      <LoaderCircle size={16} className="spin" aria-hidden />{t('finding')}
    </p>}
    {enabled && found.isError && <Problem reason={found.error} retry={() => void found.refetch()} />}
    {!searching && !choices.length && !(enabled && found.isError) && <p className="command-none" role="status">
      <SearchX size={23} aria-hidden />{t('none')}
    </p>}
    {catalog.isError && <Problem reason={catalog.error} retry={() => void catalog.refetch()} />}
    {!remote ? <More list={catalog} /> : enabled && <More list={found} />}
    <div className="command-hints small muted">
      <span><kbd>↑</kbd><kbd>↓</kbd> {t('choose')}</span>
      <span><kbd>Enter</kbd> {t('run')}</span>
      <button type="button" className="command-help" title={t('help')} aria-label={t('help')} disabled={pending}
        onClick={() => setPanel('help')}>
        <Keyboard size={17} aria-hidden /><span>{t('help')}</span>
      </button>
    </div>
  </Dialog>
}
