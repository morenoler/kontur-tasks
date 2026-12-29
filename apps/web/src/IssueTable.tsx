import { DayStamp } from './DayStamp'
import { CsvImport } from './CsvImport'
import { BulkToolbar, togglePicked } from './BulkActions'
import { LifecycleDirectory } from './IssueLifecycle'
import { ArrowDown, ArrowUp, ArrowUpDown, Check, Columns3, ListFilter, LoaderCircle, Pencil, Search, X } from 'lucide-react'
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { IssueDetail, Project, ProjectDetail } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { failure } from './identity'
import { IssueLink, useIssue, useRefreshIssues } from './issue-context'
import { validSummary } from './issue-model'
import { issueText } from './issue-text'
import { Due, MoveButton, Priority, QuickCreate, TypeIcon } from './IssueParts'
import { common, useLocale, useText } from './locale'
import { errorKey } from './organization'
import { useCatalogLabel, useOrganizationPermissions, useProject, useProjects } from './project-context'
import { formatDate, hasProjectPermission } from './projects'
import type { SearchRow } from './read-models'
import {
  columns, defaultColumns, projectQuery, singleSort, sortQuery, splitOrder, visibleColumns,
  type Column, type Field,
} from './search-model'
import { useSearch } from './search-query'
import { searchText } from './search-text'
import { teamText } from './team-text'
import { Avatar, Blank, Dropdown, More, Problem, requireConfirmation } from './ui'
import { useCommand, useSite } from './work-context'
import './styles/list.css'

const editable = { summary: 'summary', assignee: 'assignee_id', priority: 'priority_id', due: 'due_date' } as const
type InlineField = keyof typeof editable
const isEditable = (column: Column): column is InlineField => Object.hasOwn(editable, column)
const toField = (column: Column): Field => column === 'key' ? 'issue' : column

function inlineValue(row: SearchRow, field: InlineField) {
  if (field === 'summary') return row.summary
  if (field === 'due') return row.due ?? ''
  return row[field]?.id ?? ''
}

function InputCell({ field, row, project, close }: {
  field: InlineField; row: SearchRow; project: Project; close: () => void
}) {
  const t = useText(searchText)
  const base = useText(common)
  const team = useText(teamText)
  const task = useText(issueText)
  const label = useCatalogLabel()
  const refresh = useRefreshIssues()
  const id = useId()
  const [value, setValue] = useState(() => inlineValue(row, field))
  const [checked, setChecked] = useState(false)
  const [version] = useState(row.version)
  const save = useCommand<IssueDetail>(async (response) => {
    close()
    await refresh(response)
  })
  const stale = errorKey(save.error) === 'stale' || row.version !== version
  const latest = useIssue(row.key, stale)
  const dictionary = field === 'assignee' || field === 'priority'
  const details = useProject(dictionary ? project.id : undefined)
  const valid = field !== 'summary' || validSummary(value)
  const blocked = stale && (latest.isFetching || latest.isError || !latest.data || latest.data.version === version)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (save.isPending || blocked) return
    setChecked(true)
    if (!valid) return
    const next = field === 'summary' ? value.trim() : value || null
    save.mutate({ path: '/issues/' + row.id, options: {
      method: 'PATCH', version: stale ? latest.data?.version : version, body: { [editable[field]]: next },
    } }, { onError: (reason) => { if (errorKey(reason) === 'stale') void latest.refetch() } })
  }

  const props = {
    className: 'control', autoFocus: true, 'aria-label': t(field), value,
    'aria-describedby': id, 'aria-invalid': checked && !valid,
    onChange: (event: FormEvent<HTMLInputElement | HTMLSelectElement>) => setValue(event.currentTarget.value),
  }
  return <form className="cell-editor" onSubmit={submit}
    onKeyDownCapture={stale ? requireConfirmation : undefined}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape' && !save.isPending) { event.preventDefault(); close() }
      if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault()
        event.currentTarget.requestSubmit()
      }
    }}>
    {dictionary && details.isPending ? <Loading /> : dictionary && details.isError ?
      <Problem reason={details.error} retry={() => void details.refetch()} /> :
      field === 'assignee' ? <select {...props}>
        <option value="">{t('unassigned')}</option>
        {details.data?.members.filter((person) => person.assignable)
          .map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
      </select> : field === 'priority' ? <select {...props}>
        {details.data?.priorities.map((item) => <option key={item.id} value={item.id}>{label(item)}</option>)}
      </select> : <input {...props} type={field === 'due' ? 'date' : 'text'} autoComplete="off" />}
    <span id={id} className="sr-only">{t('inlineHint')}</span>
    {checked && !valid && <span className="field-error" role="alert">{task('summaryInvalid')}</span>}
    {stale && <div role="alert" className="inline-conflict">
      <strong>{task('conflict')}</strong>
      {latest.data && <span>{task('now')} · {
        field === 'summary' ? latest.data.summary : field === 'priority' ? label(latest.data.priority)
          : field === 'due' ? <DayStamp day={latest.data.due_date} /> : latest.data.assignee?.name ?? t('unassigned')
      }</span>}
      {latest.isError && <Problem reason={latest.error} retry={() => void latest.refetch()} />}
    </div>}
    {save.isError && errorKey(save.error) !== 'stale' && <Problem reason={save.error} />}
    <div className="cell-buttons">
      <button className="button primary compact" type="submit"
        disabled={save.isPending || blocked || (dictionary && !details.isSuccess)}
        title={stale ? team('reapply') : base('save')} aria-label={stale ? team('reapply') : base('save')}>
        {save.isPending ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}
        {stale && team('reapply')}
      </button>
      <button type="button" className="icon-button" disabled={save.isPending} onClick={close}
        title={base('cancel')} aria-label={base('cancel')}><X size={14} aria-hidden /></button>
    </div>
  </form>
}

function EditControl({ children, row, project, column }: {
  children: ReactNode; row: SearchRow; project: Project; column: InlineField
}) {
  const t = useText(searchText)
  const [active, setActive] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  if (active) return <InputCell field={column} row={row} project={project} close={() => {
    setActive(false)
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
  }} />
  const title = t('edit') + ' · ' + t(column) + ' · ' + row.key
  return <div className="cell-view">
    {children}
    <button className="icon-button cell-edit" ref={trigger} title={title} aria-label={title} type="button"
      onClick={() => setActive(true)}><Pencil size={13} aria-hidden /></button>
  </div>
}

function Row({ row, selected, project, check }: { row: SearchRow; selected: Column[]; project?: Project; check?:ReactNode }) {
  const { session } = useSite()
  const { locale } = useLocale()
  const t = useText(searchText)
  const label = useCatalogLabel()
  function content(field: Column): ReactNode {
    switch (field) {
      case 'key': return <div className="row-key">
        {!selected.includes('type') && row.type && <TypeIcon type={row.type} />}
        <IssueLink issueKey={row.key} className="issue-key">{row.key}</IssueLink>
      </div>
      case 'summary': return <IssueLink className="row-summary" issueKey={row.key} title={row.summary}>{row.summary}</IssueLink>
      case 'type': return row.type ? <TypeIcon type={row.type} text /> : '—'
      case 'status': return row.status ? <MoveButton issue={{ ...row, status: row.status }}
        allowed={hasProjectPermission(project, 'issue.transition')} /> : '—'
      case 'priority': return row.priority ? <Priority priority={row.priority} /> : '—'
      case 'due': return <Due value={row.due} done={row.status?.category === 'DONE'} />
      case 'assignee':
      case 'reporter': {
        const person = row[field]
        return person ? <div className="person">
          <Avatar size="tiny" name={person.name} id={person.id} /><span className="truncate">{person.name}</span>
        </div> : <span className="muted">{t('unassigned')}</span>
      }
      case 'project': return project?.name ?? row.project ?? '—'
      case 'resolution': return row.resolution ? label(row.resolution) : '—'
      case 'parent': return row.parent ? <IssueLink issueKey={row.parent.key}>{row.parent.key}</IssueLink> : '—'
      case 'points': return row.points?.toLocaleString(locale) ?? '—'
      case 'component':
      case 'sprint':
      case 'labels':
      case 'fixVersion': return row[field]?.join(', ') || '—'
      case 'created':
      case 'updated': {
        const value = row[field]
        return value ? formatDate(value, locale, session.user.timezone, true) : '—'
      }
    }
  }
  return <tr role="row">
    {check && <td role="cell" className="batch-select">{check}</td>}
    {selected.map((column) => <td role="cell" className={'col-' + column} key={column}>
      {!defaultColumns.includes(column) ? <>
        <span className="compact-cell-caption" aria-hidden>{t(column)}</span>
        <div>{content(column)}</div>
      </> : project && isEditable(column) && hasProjectPermission(project, column === 'assignee' ? 'issue.assign' : 'issue.edit')
        ? <EditControl row={row} project={project} column={column}>{content(column)}</EditControl>
        : content(column)}
    </td>)}
  </tr>
}

export function ColumnChooser({ selected, onChange }: { selected: Column[]; onChange: (columns: Column[]) => void }) {
  const t = useText(searchText)
  return <Dropdown className="column-chooser" label={t('columns')} trigger={<><Columns3 size={16} aria-hidden /><span>{t('columns')}</span></>}>
    {() => <>
      {columns.map((column) => <label key={column} className="menu-item check">
        <input type="checkbox" checked={selected.includes(column)} disabled={column === 'key' || column === 'summary'}
          onChange={(event) => onChange(event.target.checked ? [...selected, column] : selected.filter((item) => item !== column))} />
        {t(column)}
      </label>)}
      <hr />
      <button className="menu-item" type="button" onClick={() => onChange([...defaultColumns])}>{t('resetColumns')}</button>
    </>}
  </Dropdown>
}

interface TableProps {
  query: string
  selected: Column[]
  onSort: (jql: string) => void
  project?: ProjectDetail
  reset?: () => void
  children?: ReactNode
}

export function IssueTable({ query, selected, onSort, project, reset, children }: TableProps) {
  const t = useText(searchText)
  const results = useSearch(query)
  const bulk = useOrganizationPermissions().data?.permissions.includes('bulk.use')
  const {locale}=useLocale()
  const [basket,choose]=useState({query,items:new Map<string,number>()})
  const picked=basket.query===query?basket.items:new Map<string,number>()
  const pick=(items:Map<string,number>)=>choose({query,items})
  const all=results.items.length>0&&results.items.every(r=>picked.has(r.id))
  const select=locale==='en'?'Select':'Выбрать'
  const projects = useProjects()
  const sort = singleSort(splitOrder(query).order)
  const toolbar = children && <div className="page-toolbar list-toolbar">
    <h2 className="result-count" aria-live="polite">
      {t('results')}
      {results.isSuccess && <span>{results.hasNextPage && t('loaded') + ' '}{results.items.length.toLocaleString(locale)}</span>}
    </h2>
    {children}
  </div>
  if (results.isPending) return <>{toolbar}<Loading /></>
  if (results.isError) {
    const { status, errors } = failure(results.error)
    return <>{toolbar}<Problem reason={results.error} retry={status === 422 ? undefined : () => void results.refetch()}>
      {status === 422 ? <div>{t('queryError')}
        {errors?.map((error, index) => <p key={index}>
          {error.message ?? (error.field + ' · ' + error.code)}
          {typeof error.position === 'number' && <> · {t('position')} {error.position}</>}
          {error.expected && <> · {t('expected')} {error.expected}</>}
        </p>)}
      </div> : undefined}
    </Problem></>
  }
  return <>
    {toolbar}
    {!results.items.length ? <Blank title={t(project && !reset ? 'noIssues' : 'noMatches')} icon={Search}
      hint={reset ? t('matchesHint') : project && hasProjectPermission(project, 'issue.create') ? t('noIssuesHint') : undefined}>
      {reset && <button className="button" type="button" onClick={reset}>{t('reset')}</button>}
    </Blank> : <>
      {bulk && <BulkToolbar query={query} picked={picked} clear={()=>pick(new Map())}/>}
      <div className="table-scroll" tabIndex={0} role="region" aria-label={t('list')}>
        <table role="table" className="issue-table" aria-label={t('list')}>
          <thead role="rowgroup"><tr role="row">{bulk&&<th role="columnheader" className="batch-select" scope="col">
            <input type="checkbox" aria-label={locale==='en'?'Select loaded issues':'Выбрать загруженные задачи'}
              checked={all} disabled={!all&&results.items.length>1000}
              onChange={()=>pick(all?new Map():new Map(results.items.map(r=>[r.id,r.version])))}/>
          </th>}{selected.map((column) => {
            const field = toField(column)
            const sorted = sort?.field === field
            const Icon = sort?.direction === 'DESC' ? ArrowDown : ArrowUp
            return <th role="columnheader" className={'col-' + column} key={column} scope="col"
              aria-sort={sorted ? sort?.direction === 'DESC' ? 'descending' : 'ascending' : 'none'}>
              <button type="button" onClick={() => onSort(sortQuery(query, field))} title={t('sort') + ' · ' + t(column)}>
                {t(column)}{sorted ? <Icon size={14} aria-hidden /> : <ArrowUpDown size={13} className="sort-hint" aria-hidden />}
              </button>
            </th>
          })}</tr></thead>
          <tbody role="rowgroup">{results.items.map((row) => <Row key={row.id} row={row} selected={selected}
            check={bulk&&<input type="checkbox" aria-label={select+' '+row.key} checked={picked.has(row.id)}
              disabled={!picked.has(row.id)&&picked.size>=1000} onChange={()=>pick(togglePicked(picked,row))}/>}
            project={project ?? projects.items.find((item) => item.key === row.project)} />)}</tbody>
        </table>
      </div>
      <More list={results} />
    </>}
    {project && <QuickCreate project={project} />}
  </>
}

export function ProjectList({ project }: { project: ProjectDetail }) {
  const t = useText(searchText)
  const label = useCatalogLabel()
  const [params, setParams] = useSearchParams()
  const [text, setText] = useState(params.get('q') ?? '')
  const selected = visibleColumns(params.get('columns')?.split(',') ?? null)
  const query = projectQuery(project.key, params)
  const toolbar = useRef<HTMLDivElement>(null)
  const catalogs = { status: project.statuses, type: project.types, priority: project.priorities }
  const filters = ['status', 'type', 'priority', 'assignee'] as const
  const active = filters.filter((field) => params.get(field))
  const filtered = !!params.get('q') || active.length > 0
  function filterLabel(field: typeof filters[number]) {
    const value = params.get(field)
    if (field === 'assignee') {
      if (value === 'currentUser()') return t('me')
      if (value === 'empty') return t('unassigned')
      return project.members.find((person) => person.id === value)?.name ?? value
    }
    const match = catalogs[field].find((item) => item.code === value)
    return match ? label(match) : value
  }
  function update(key: string, value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }
  function reset() {
    setText('')
    const next = new URLSearchParams(params)
    for (const key of ['q', ...filters]) next.delete(key)
    setParams(next, { replace: true })
  }
  return <section className="list-view">
    <div className="page-toolbar list-toolbar" ref={toolbar}>
      <form className="list-search" onSubmit={(event) => { event.preventDefault(); update('q', text.trim()) }}>
        <input className="control" type="search" value={text} placeholder={t('searchList')} aria-label={t('searchList')}
          onChange={(event) => { setText(event.target.value); if (!event.target.value) update('q', '') }} />
        <button type="submit" className="icon-button" title={t('run')} aria-label={t('run')}><Search size={16} aria-hidden /></button>
      </form>
      <Dropdown className="list-filter-menu" label={t('filterBy')} side="start" trigger={<>
        <ListFilter size={16} aria-hidden /><span>{t('filterBy')}</span>{active.length > 0 && <span className="filter-dot" />}
      </>}>
        {() => <>
          {(['status', 'type', 'priority'] as const).map((field) => <label className="field" key={field}>{t(field)}
            <select className="control" value={params.get(field) ?? ''} onChange={(event) => update(field, event.target.value)}>
              <option value="">{t('all')}</option>
              {catalogs[field]
                .map((entry) => <option key={entry.id} value={entry.code}>{label(entry)}</option>)}
            </select>
          </label>)}
          <label className="field">{t('assignee')}
            <select className="control" value={params.get('assignee') ?? ''} onChange={(event) => update('assignee', event.target.value)}>
              <option value="">{t('all')}</option>
              <option value="currentUser()">{t('me')}</option>
              <option value="empty">{t('unassigned')}</option>
              {project.members.map((person) => <option value={person.id} key={person.id}>{person.name}</option>)}
            </select>
          </label>
          {filtered && <button className="text-action" type="button" onClick={reset}>{t('reset')}</button>}
        </>}
      </Dropdown>
      {filtered && !active.length && <button type="button" className="button plain compact" onClick={reset}>{t('reset')}</button>}
      <ColumnChooser selected={selected} onChange={(next) => update('columns', next.join(','))} />
      <CsvImport project={project} />
      <LifecycleDirectory project={project} />
    </div>
    {active.length > 0 && <div className="applied-filters" role="group" aria-label={t('listFilter')}>
      {active.map((field) => {
        const name = t(field) + ' · ' + filterLabel(field)
        const action = t('removeFilter') + ' · ' + name
        return <button key={field} type="button" title={action} aria-label={action}
          onClick={() => {
            update(field, '')
            toolbar.current?.querySelector<HTMLButtonElement>('.list-filter-menu > button')?.focus({ preventScroll: true })
          }}>
          <span className="truncate">{name}</span><X size={14} aria-hidden />
        </button>
      })}
      <button type="button" className="button plain compact" onClick={reset}>{t('reset')}</button>
    </div>}
    <IssueTable query={query} selected={selected} project={project} reset={filtered ? reset : undefined}
      onSort={(jql) => update('sort', splitOrder(jql).order)} />
  </section>
}
