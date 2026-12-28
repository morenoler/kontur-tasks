import { Bookmark, ChevronDown, Filter, Plus, Search, Trash2, X } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { Member } from '../../../packages/contracts/src/types.js'
import { FilterSharing } from './FilterSharing'
import { FeatureGate } from './features'
import { DigestInbox } from './FilterDigests'
import { Loading } from './frame'
import {ExportControl} from './Jobs'
import { ColumnChooser, IssueTable } from './IssueTable'
import { common, useText, useTitle } from './locale'
import { canReadTeam, errorKey } from './organization'
import { ReportButton } from './ReportButton'
import { Favorite, useCatalogLabel, useProject, useProjects } from './project-context'
import type { SavedFilter } from './read-models'
import {
  allIssues, buildFilter, emptyClause, fields, operations, parseBasic, splitOrder, visibleColumns,
  type Clause, type Column,
} from './search-model'
import { searchText } from './search-text'
import { teamText } from './team-text'
import { Blank, Cancel, Dialog, Dropdown, More, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import './styles/search.css'

function ClauseValue({ clause, change, projectKey }: {
  clause: Clause; change: (item: Clause) => void; projectKey?: string
}) {
  const { field, value, operator } = clause
  const t = useText(searchText)
  const { tenant } = useSite()
  const catalog = useProjects()
  const label = useCatalogLabel()
  const id = useId()
  const listId = id + '-options'
  const project = catalog.items.find((item) => item.key === projectKey) ?? catalog.items[0]
  const isDictionary = ['type', 'status', 'resolution', 'priority'].includes(field)
  const isPerson = field === 'assignee' || field === 'reporter'
  const people = usePages<Member>('/members?limit=100', isPerson && canReadTeam(tenant.role))
  const detail = useProject(isDictionary ? project?.id : undefined)
  const named = field === 'fixVersion' || field === 'component'
  const scope = projectKey && project?.key === projectKey ? project.id : undefined
  const choices = usePages<{ id: string; name: string }>(
    '/projects/' + scope + (field === 'fixVersion' ? '/releases' : '/components') + '?limit=100', named && !!scope)
  const entries = detail.data
  const dict = field === 'type' ? entries?.types : field === 'status' ? entries?.statuses
    : field === 'priority' ? entries?.priorities : entries?.resolutions
  if (operator.endsWith('EMPTY')) return <span />
  function setValue(next: string) { change({ ...clause, value: next }) }
  const name = t('value') + ' · ' + t(field)
  if (field === 'statusCategory') return <select className="control" aria-label={name}
    value={value} onChange={(event) => setValue(event.target.value)}>
    <option value="">{t('all')}</option>
    <option value="TODO">{t('todo')}</option>
    <option value="IN_PROGRESS">{t('progress')}</option>
    <option value="DONE">{t('done')}</option>
    {value && !['TODO', 'IN_PROGRESS', 'DONE'].includes(value) && <option value={value}>{value}</option>}
  </select>
  if (field === 'project') return <select className="control" aria-label={name}
    value={value} onChange={(event) => setValue(event.target.value)}>
    <option value="">{t('all')}</option>
    {catalog.items.map((item) => <option key={item.id} value={item.key}>{item.name} · {item.key}</option>)}
    {value && !catalog.items.some((item) => item.key === value) && <option value={value}>{value}</option>}
  </select>
  if (isPerson) return <select className="control" aria-label={name} value={value} onChange={(event) => setValue(event.target.value)}>
    <option value="">{t('all')}</option>
    <option value="currentUser()">{t('me')}</option>
    {people.items.filter(({ state }) => state === 'ACTIVE').map((item) =>
      <option key={item.id} value={item.user_id}>{item.name}</option>)}
    {value && value !== 'currentUser()' && !people.items.some((item) => item.user_id === value) &&
      <option value={value}>{value}</option>}
  </select>
  const date = ['due', 'created', 'updated'].includes(field)
  return <>
    <input className="control" autoComplete="off" aria-label={name} value={value}
      placeholder={field === 'summary' ? t('searchList') : date ? 'YYYY-MM-DD' : t('value')}
      inputMode={field === 'points' ? 'decimal' : undefined}
      list={date || isDictionary || (named && scope) ? listId : undefined} onChange={(event) => setValue(event.target.value)} />
    {named && scope && <datalist id={listId}>
      {choices.items.map((item) => <option value={item.name} key={item.id} />)}
    </datalist>}
    {isDictionary && <datalist id={listId}>
      {dict?.map((item) => <option value={item.code} label={label(item)} key={item.id} />)}
    </datalist>}
    {date && <datalist id={listId}><option value="startOfDay()" label={t('today')} /></datalist>}
  </>
}

function QueryEditor({ query, advanced, run }: {
  query: string; advanced: boolean; run: (value: string, advanced: boolean) => void
}) {
  const t = useText(searchText)
  const [text, setText] = useState(query)
  const [basic, setBasic] = useState(() => !advanced && parseBasic(query) !== null)
  const [clauses, setClauses] = useState<Clause[]>(() => {
    const initial = parseBasic(query)
    return initial?.length ? initial : [emptyClause()]
  })
  const [order, setOrder] = useState(splitOrder(query).order)
  const [changed, setChanged] = useState(false)
  const projectKey = clauses.find((item) => item.field === 'project' && item.operator === '=')?.value
  function activeQuery() {
    if (!basic || !changed) return text.trim() || allIssues
    const active = clauses.filter((item) => item.operator.endsWith('EMPTY') || item.value.trim())
    const condition = active.length === 1 && active[0]?.field === 'summary' && active[0]?.operator === '~' &&
      /^[A-Z][A-Z0-9]{1,9}-[1-9]\d*$/i.test(active[0].value.trim())
      ? 'issue = ' + active[0].value.trim().toUpperCase() : buildFilter(active)
    return condition + (order ? ' ORDER BY ' + order : '')
  }
  function change(index: number, clause: Clause) {
    setChanged(true)
    setClauses(clauses.map((item, position) => position === index ? clause : item))
  }
  function switchEditor(next: boolean) {
    if (basic === next) return
    if (next) {
      const converted = parseBasic(text)
      if (!converted) return
      setClauses(converted.length ? converted : [emptyClause()])
      setOrder(splitOrder(text).order)
      setChanged(false)
    } else setText(activeQuery())
    setBasic(next)
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    run(activeQuery(), !basic)
  }
  const convertible = basic || parseBasic(text) !== null
  return <form className="query-form" onSubmit={submit}>
    <div className="query-controls">
      <div className="switch-mode">
        <button type="button" aria-pressed={basic} disabled={!convertible} onClick={() => switchEditor(true)}>{t('basic')}</button>
        <button type="button" aria-pressed={!basic} onClick={() => switchEditor(false)}>{t('advanced')}</button>
      </div>
      {!convertible && <span className="field-hint">{t('onlyAdvanced')}</span>}
    </div>
    {basic ? <div className="query-builder">
      {clauses.map((clause, index) => <div key={index} className="query-row" role="group"
        aria-label={t('condition') + ' ' + (index + 1)}>
        <select className="control" aria-label={t('field')} value={clause.field}
          onChange={(event) => {
            const field = event.target.value as Clause['field']
            change(index, { field, operator: operations(field)[0]!, value: '' })
          }}>
          {fields.map((field) => <option key={field} value={field}>{t(field)}</option>)}
        </select>
        <select className="control" aria-label={t('operation')} value={clause.operator}
          onChange={(event) => change(index, { ...clause, operator: event.target.value })}>
          {operations(clause.field).map((operator) =>
            <option value={operator} key={operator}>{t(operator as keyof typeof searchText)}</option>)}
        </select>
        <ClauseValue clause={clause} projectKey={projectKey} change={(next) => change(index, next)} />
        {clauses.length > 1 && <button className="icon-button" type="button" aria-label={t('remove')} title={t('remove')}
          onClick={() => { setClauses(clauses.filter((_, position) => index !== position)); setChanged(true) }}>
          <X size={17} aria-hidden />
        </button>}
      </div>)}
    </div> : <textarea className="control jql-editor" value={text} aria-label={t('query')} spellCheck={false}
      rows={3} onChange={(event) => setText(event.target.value)} placeholder={t('queryHint')}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); run(activeQuery(), true) }
      }} />}
    <div className="query-buttons">
      {basic && <button type="button" className="button plain compact" disabled={clauses.length >= 100}
        onClick={() => setClauses([...clauses, emptyClause()])}><Plus size={16} aria-hidden />{t('add')}</button>}
      <button type="button" className="button plain compact" onClick={() => {
        setText(allIssues); setOrder(''); setClauses([emptyClause()]); setChanged(false)
        run(allIssues, !basic)
      }}>{t('reset')}</button>
      <button className="button primary" type="submit"><Search size={16} aria-hidden />{t('run')}</button>
    </div>
  </form>
}

function FiltersMenu() {
  const t = useText(searchText)
  const { path } = useSite()
  const feed = usePages<SavedFilter>('/filters')
  return <Dropdown label={t('filters')} className="filter-menu" trigger={<>
    <Filter size={16} aria-hidden />{t('filters')}<ChevronDown size={14} aria-hidden />
  </>}>
    {(close) => <>
      {feed.isPending && <Loading />}
      {feed.isError && <Problem reason={feed.error} retry={() => void feed.refetch()} />}
      {feed.isSuccess && (!feed.items.length ? <Blank title={t('noFilters')} icon={Bookmark} hint={t('noFiltersHint')} /> : <>
        {feed.items.map((filter) => <Link className="menu-item" key={filter.id} onClick={close}
          to={path('/search?filter_id=' + encodeURIComponent(filter.id))}>
          <Bookmark size={15} aria-hidden />{filter.name}
        </Link>)}
        <More list={feed} />
      </>)}
    </>}
  </Dropdown>
}

interface FilterDialogProps {
  source?: SavedFilter
  removing: boolean
  jql: string
  selected: Column[]
  close: () => void
  done: (filter?: SavedFilter) => void
  reload: () => void
}

function FilterDialog({ source, removing, jql, selected, close, done, reload }: FilterDialogProps) {
  const t = useText(searchText)
  const base = useText(common)
  const team = useText(teamText)
  const invalidate = useInvalidate()
  const { notify } = useSite()
  const [original] = useState(source)
  const [name, setName] = useState(source?.name ?? '')
  const [copy, setCopy] = useState(false)
  const save = useCommand<SavedFilter | undefined>(async (response) => {
    await invalidate('/filters', '/home', '/boards/', '/sprints/', '/filter-digests')
    close()
    notify(t(removing ? 'removed' : 'saved'))
    done(response)
  })
  const stale = source && !copy && (original?.version !== source.version || errorKey(save.error) === 'stale')
  const altered = original?.version !== source?.version
  const title = removing ? 'filterDelete' : source && !copy ? 'filterEdit' : 'newFilter'
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (save.isPending || (!removing && !name.trim()) || (stale && !altered)) return
    const body = { name: name.trim(), columns: selected, jql }
    const existing = source && !copy
    const resource = existing ? '/filters/' + source.id : '/filters'
    save.mutate({ path: resource, options: removing ? { method: 'DELETE', version: source?.version }
      : existing ? { method: 'PATCH', version: source.version, body } : { method: 'POST', body },
    }, { onError: (reason) => { if (errorKey(reason) === 'stale') reload() } })
  }
  return <Dialog size="small" title={t(title)} onClose={close} busy={save.isPending}>
    <form className="dialog-form" onSubmit={submit}
      onKeyDownCapture={stale ? requireConfirmation : undefined}>
      {stale && <div className="conflict" role="alert">
        <strong>{team('staleCurrent')} · {source.name}</strong><code>{source.jql}</code>
        <span>{source.columns.join(', ')}</span>
      </div>}
      {removing ? <><strong>{source?.name}</strong><p className="note warning">{t('deleteWarning')}</p></> : <>
        <label className="field">{t('filterName')}
          <input className="control" required data-focus autoComplete="off" placeholder={t('nameExample')}
            value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <code className="filter-query">{jql}</code>
        {source && <label className="check"><input type="checkbox" checked={copy}
          onChange={(event) => setCopy(event.target.checked)} />{t('saveAs')}</label>}
      </>}
      {save.isError && <Problem reason={save.error} />}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={save.isPending} />
        <Submit busy={save.isPending} danger={removing} disabled={(!removing && !name.trim()) || (stale && !altered)}>
          {removing ? base('delete') : stale ? team('reapply') : base('save')}
        </Submit>
      </div>
    </form>
  </Dialog>
}

export default function SearchPage() {
  const t = useText(searchText)
  const { api, key } = useSite()
  const [params, setParams] = useSearchParams()
  const [dialog, setDialog] = useState<'save' | 'delete'>()
  const id = params.get('filter_id')
  const path = '/filters/' + encodeURIComponent(id ?? '')
  const filter = useQuery({
    queryKey: [...key, path], queryFn: ({ signal }) => api.request<SavedFilter>(path, { signal }), enabled: !!id,
  })
  const saved = id ? filter.data : undefined
  const jql = params.get('jql')?.trim() || saved?.jql || allIssues
  const advanced = params.get('mode') === 'jql'
  const selected = visibleColumns(params.get('columns')?.split(',') ?? saved?.columns ?? null)
  useTitle(saved?.name ?? t('search'))
  function run(query: string, mode = advanced) {
    const next = new URLSearchParams(params)
    next.set('jql', query)
    if (mode) next.set('mode', 'jql')
    else next.delete('mode')
    setParams(next)
  }
  return <section className="page search-page">
    <header className="page-head"><h1>{saved?.name ?? t('search')}</h1><div className="search-menus"><FeatureGate module="CHANNELS"><DigestInbox /></FeatureGate><FiltersMenu /></div></header>
    {id && filter.isPending ? <Loading /> : id && filter.isError ?
      <Problem reason={filter.error} retry={() => void filter.refetch()} /> : <>
      <QueryEditor key={[id, jql, advanced].join(':')} query={jql} advanced={advanced} run={run} />
      <div className="page-toolbar list-toolbar">
        <button type="button" className="button compact" onClick={() => setDialog('save')}>
          <Bookmark size={15} aria-hidden />{t(saved && saved.role !== 'VIEW' ? 'filterEdit' : 'newFilter')}
        </button>
        {saved?.role === 'OWNER' && <button type="button" className="icon-button" onClick={() => setDialog('delete')}
          aria-label={t('filterDelete')} title={t('filterDelete')}><Trash2 size={16} aria-hidden /></button>}
        {saved && <Favorite kind="filter" item={saved} />}
        {saved && <FilterSharing filter={saved} key={saved.id} />}
        {saved && <ReportButton kind="FILTER" id={saved.id} name={saved.name}/>}
        <ExportControl jql={jql} selected={selected}/>
        <ColumnChooser selected={selected} onChange={(items) => {
          const next = new URLSearchParams(params)
          next.set('columns', items.join(','))
          setParams(next, { replace: true })
        }} />
      </div>
      <IssueTable query={jql} selected={selected} onSort={run} reset={jql === allIssues ? undefined : () => run(allIssues)} />
      {dialog && <FilterDialog source={saved?.role === 'VIEW' ? undefined : saved} jql={jql} selected={selected} removing={dialog === 'delete'}
        close={() => setDialog(undefined)} done={(next) => setParams(next?.id ? { filter_id: next.id } : {})}
        reload={() => void filter.refetch()} />}
    </>}
  </section>
}
