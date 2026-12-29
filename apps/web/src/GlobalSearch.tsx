import { ArrowRight, List, Search, SearchX, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Loading } from './frame'
import { commandKey } from './command-model'
import { editableTarget, IssueLink } from './issue-context'
import { issueRoute, validKey } from './issue-model'
import { TypeIcon } from './IssueParts'
import { useText } from './locale'
import { ProjectMark, useProjectSearch } from './project-context'
import { projectRoute } from './projects'
import { quickFilter } from './search-model'
import { useSearch } from './search-query'
import { searchText } from './search-text'
import { Dialog, Problem, outsidePopup } from './ui'
import { useDebounced, useSite } from './work-context'
import './styles/search.css'

function SearchField({ mobile, close }: { mobile?: boolean; close?: () => void }) {
  const t = useText(searchText)
  const { path } = useSite()
  const navigate = useNavigate()
  const resultId = useId()
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [focused, setFocused] = useState(false)
  const value = query.trim()
  const debounced = useDebounced(value, 360)
  const open = focused && !!value
  const ready = open && value === debounced
  const findProjects = ready && value.length <= 160
  const projects = useProjectSearch(debounced, { limit: 3, enabled: findProjects })
  const issues = useSearch(quickFilter(debounced), ready, true)
  const results = path('/search?jql=' + encodeURIComponent(quickFilter(value)))

  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (outsidePopup(event, root.current)) setFocused(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open])

  function finish() {
    setQuery('')
    setFocused(false)
    input.current?.blur()
    close?.()
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    finish()
    const key = value.toUpperCase()
    navigate(validKey(key) ? path(issueRoute(key)) : results)
  }
  function keys(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      finish()
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const links = Array.from(root.current?.querySelectorAll('a') ?? [])
    if (!links.length) return
    event.preventDefault()
    const index = links.findIndex((link) => link === document.activeElement)
    const next = index + (event.key === 'ArrowDown' ? 1 : -1)
    if (next < 0 || next >= links.length) input.current?.focus()
    else links[next]?.focus()
  }

  return <div className={'global-search' + (mobile ? ' mobile' : ' desktop')} ref={root} onKeyDown={keys}>
    <form className="searchbox" role="search" onSubmit={submit}>
      <Search size={17} aria-hidden />
      <input className="control" type="search" ref={input} autoFocus={mobile} data-focus={mobile}
        aria-label={t('quickSearch')} placeholder={t('searchPlaceholder')} aria-keyshortcuts="/"
        aria-controls={open ? resultId : undefined}
        value={query} autoComplete="off" onFocus={() => setFocused(true)}
        onChange={(event) => { setFocused(true); setQuery(event.target.value) }} />
      {!query && !mobile && <kbd aria-hidden>/</kbd>}
      {query && <button className="icon-button" type="button" aria-label={t('clearSearch')}
        onClick={() => { setQuery(''); input.current?.focus() }}><X size={15} aria-hidden /></button>}
    </form>
    {mobile && !value && <Link className="menu-item quick-browse" to={path('/search')} onClick={finish}>
      <List size={17} aria-hidden />{t('allIssues')}<ArrowRight size={16} aria-hidden />
    </Link>}
    {open && <div className="quick-results" id={resultId} role="region" aria-label={t('results')}
      aria-busy={!ready || issues.isPending || (findProjects && projects.isPending)} onMouseDown={(event) => {
      // Keep input focus until the result's click. WebKit can dismiss the list on blur.
      if (event.button === 0 && event.target instanceof Element && event.target.closest('a')) event.preventDefault()
    }}>
      {findProjects && projects.isError &&
        <Problem reason={projects.error} retry={() => void projects.refetch()} />}
      {findProjects && projects.isSuccess && projects.items.length > 0 && <>
        <div className="menu-caption">{t('projects')}</div>
        {projects.items.map((project) => <Link className="menu-item quick-project" key={project.id}
          to={path(projectRoute(project))} title={project.name} onClick={finish}>
          <ProjectMark project={project} size="small" />
          <span className="truncate">{project.name}</span>
          {project.name !== project.key && <span className="issue-key">{project.key}</span>}
        </Link>)}
        {projects.hasNextPage && <Link to={path('/projects?q=' + encodeURIComponent(value))}
          className="menu-item all-results" onClick={finish}>{t('projectMatches')}<ArrowRight size={15} aria-hidden /></Link>}
      </>}
      <div className="menu-caption">{t('issues')}</div>
      {value !== debounced || issues.isPending ? <Loading /> : issues.isError ?
        <Problem reason={issues.error} retry={() => void issues.refetch()} /> : !issues.items.length ?
        <p className="quick-none" role="status"><SearchX size={16} aria-hidden />{t('noMatches')}</p> : issues.items.map((row) =>
        <IssueLink className="menu-item quick-issue" key={row.id} issueKey={row.key} onClick={finish} title={row.summary}>
          <span className="quick-symbol">{row.type && <TypeIcon type={row.type} />}</span>
          <span className="issue-key">{row.key}</span>
          <span className="quick-summary">{row.summary}</span>
        </IssueLink>)}
      <Link to={results} className="menu-item all-results" onClick={finish}>
        {t('allMatches')}<ArrowRight size={15} aria-hidden />
      </Link>
    </div>}
  </div>
}

export function GlobalSearch() {
  const t = useText(searchText)
  const [mobile, setMobile] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    function keyboard(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || editableTarget(event.target) || document.querySelector('dialog[open]')) return
      if (commandKey(event) !== 'search' || event.repeat) return
      event.preventDefault()
      const desktop = ref.current?.querySelector('input')
      if (desktop?.offsetWidth) desktop.focus()
      else setMobile(true)
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  }, [])
  return <div className="quick-root" ref={ref}>
    <SearchField />
    <button className="icon-button mobile-quick" type="button" aria-label={t('openSearch')} onClick={() => setMobile(true)}>
      <Search size={19} aria-hidden />
    </button>
    {mobile && <Dialog title={t('quickSearch')} onClose={() => setMobile(false)} className="mobile-search">
      <SearchField mobile close={() => setMobile(false)} />
    </Dialog>}
  </div>
}
