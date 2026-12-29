import {
  DndContext, DragOverlay, MouseSensor, pointerWithin, TouchSensor, useDraggable, useDroppable, useSensor,
  useSensors, type DragEndEvent, type DragStartEvent,
} from '@dnd-kit/core'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import {
  CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Columns3, Ellipsis, Filter, Inbox, Layers,
  LoaderCircle, SearchX, UserRound, X, Settings2, Plus, TriangleAlert,
} from 'lucide-react'
import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { BoardRef, BoardLayout } from '../../../packages/contracts/src/boards.js'
import type { ProjectDetail, Transition } from '../../../packages/contracts/src/types.js'
import { BoardActions, Order, useCardActions } from './BoardActions'
import { secondsText, statusTone } from './issue-model'
import { allowedTargets, matchesCard, uniqueCards, cardColor, groupCards, type BoardFilter } from './board-model'
import { boardText } from './board-text'
import { Loading } from './frame'
import { IssueLink, useIssues, useStatusAction } from './issue-context'
import { issueText } from './issue-text'
import { Due, FlagMark, Priority, QuickCreate, StatusBadge, StatusIcon, TypeIcon } from './IssueParts'
import { useLocale, useText } from './locale'
import { ReportButton } from './ReportButton'
import { Favorite, useCatalogLabel } from './project-context'
import { boardRoute, hasProjectPermission } from './projects'
import type { Board as BoardData, BoardColumn as ColumnData, BoardCard as Issue } from './read-models'
import { searchText } from './search-text'
import { Avatar, Dropdown, More, Problem, SearchBox } from './ui'
import { useCommand, useDebounced, useInvalidate, usePages, useSite } from './work-context'
import './styles/board.css'

const SprintPanel = lazy(()=>import('./SprintPanel'))
const BoardSettings = lazy(()=>import('./BoardSettings'))

interface Dragging {
  issue: Issue
  column: string
}

function CardContent({ issue, multi, allowed, items, overlay = false }: {
  issue: Issue; multi: boolean; allowed: boolean; items?: Issue[]; overlay?: boolean
}) {
  const { busy, open } = useStatusAction(issue)
  const t = useText(boardText)
  const task = useText(issueText)
  const {locale} = useLocale()
  const {layout, backlog} = useCardActions()
  const fields = layout.card_fields
  const title = <><span className="sr-only">{issue.key} · </span>{issue.summary}</>
  return <>
    <div className="board-card-head">
      {fields.includes('type') && <TypeIcon type={issue.type} />}
      <span className="issue-key">{issue.key}</span>
      {issue.flagged && <FlagMark />}
      {items && !overlay && <Order issue={issue} items={items} />}
      {allowed && !overlay && <button className="icon-button card-options" type="button" aria-disabled={busy} aria-haspopup="dialog"
        aria-label={t('move') + ' · ' + issue.key} title={t('move')}
        onMouseDown={(event) => event.stopPropagation()} onTouchStart={(event) => event.stopPropagation()}
        onClick={open}>
        <Ellipsis size={18} aria-hidden />
      </button>}
    </div>
    {overlay ? <span className="card-title">{title}</span> :
      <IssueLink className="card-title" issueKey={issue.key}>{title}</IssueLink>}
    {fields.includes('labels') && !!issue.labels.length && <div className="card-tags">{issue.labels.map(item=><span key={item}>{item}</span>)}</div>}
    <div className="board-card-details">
      {multi && <StatusBadge status={issue.status} />}
      {fields.includes('priority') && <Priority priority={issue.priority} text={false} />}
      {(fields.includes('points') || backlog) && issue.points!==null && <span className="card-points" title={task('points')}>{issue.points.toLocaleString(locale)}</span>}
      {backlog && issue.original_seconds!==null && <span title={task('original_seconds')}>{secondsText(issue.original_seconds,locale)}</span>}
      {(fields.includes('remaining_seconds') || backlog) && issue.remaining_seconds!==null && <span title={task('remaining_seconds')}>{task('remaining_seconds')} · {secondsText(issue.remaining_seconds,locale)}</span>}
      {fields.includes('due_date') && issue.due_date && <Due value={issue.due_date} done={issue.status.category === 'DONE'} icon={CalendarDays} />}
      {fields.includes('assignee') && <span className="card-person" title={issue.assignee?.name ?? task('unassigned')}>
        <span className="sr-only">{task('assignee_id')} · {issue.assignee?.name ?? task('unassigned')}</span>
        {issue.assignee ? <>
          <span className="card-owner truncate" aria-hidden>{issue.assignee.name}</span>
          <Avatar size="small" name={issue.assignee.name} id={issue.assignee.id} />
        </>
          : <span className="empty-avatar"><UserRound size={14} aria-hidden /></span>}
      </span>}
    </div>
    {busy && <span className="moving-label" role="status"><LoaderCircle className="spin" size={14} aria-hidden />{t('pending')}</span>}
  </>
}

function Card({ issue, column, items, allowed }: { issue: Issue; column: ColumnData; items: Issue[]; allowed: boolean }) {
  const { moving } = useIssues()
  const {rankable,layout,busy} = useCardActions()
  const color = cardColor(issue,layout.color_by)
  const disabled = (!allowed && !rankable) || !!moving || busy
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: issue.id, data: { issue, column: column.id }, disabled,
  })
  return <article ref={setNodeRef} className={'board-card' + (isDragging ? ' dragging' : '') + (disabled ? '' : ' movable') + (issue.flagged ? ' is-flagged' : '')}
    style={color?{borderInlineStart:'4px solid '+color}:undefined}
    aria-busy={moving === issue.id} data-card-id={issue.id} data-lane={issue.lane?.id??''} data-card-key={issue.key} {...listeners}>
    <CardContent issue={issue} multi={column.statuses.length > 1} allowed={allowed} items={items} />
  </article>
}

type Target = 'available' | 'blocked' | 'pending' | 'source' | null

function Column({ column, project, filter, target, resource, previous, next }: {
  column: ColumnData; project: ProjectDetail; filter: BoardFilter; target: Target; resource: string
  previous?: string; next?: string
}) {
  const t = useText(boardText)
  const { locale } = useLocale()
  const { key, api } = useSite()
  const { create } = useIssues()
  const { backlog, grouping, rankable } = useCardActions()
  const { setNodeRef, isOver } = useDroppable({ id: column.id, disabled: target === 'source' && !rankable })
  const filtered = Boolean(filter.assignee || filter.text || filter.priority)
  const [expanded, setExpanded] = useState(false)
  const pagePath = resource + (resource.includes('?')?'&':'?') + 'column_id=' + encodeURIComponent(column.id)
  const pages = useInfiniteQuery({
    queryKey: [...key, pagePath],
    queryFn: async ({ signal, pageParam }) => {
      const cursor = pageParam ? '&cursor=' + encodeURIComponent(pageParam) : ''
      const result = await api.request<BoardData>(pagePath + cursor, { signal })
      const part = result.columns.find(({ id }) => id === column.id)
      if (!part) throw new Error('Missing requested board column')
      return part
    },
    enabled: expanded,
    initialPageParam: null as string | null,
    initialData: { pages: [column], pageParams: [null] },
    getNextPageParam: (last) => last.has_more ? last.next_cursor : null,
    gcTime: 0,
  })
  const pageData = expanded ? pages.data.pages : [column]
  const items = uniqueCards(pageData).filter((card) => matchesCard(card, filter))
  const count = pageData[0]?.count ?? column.count
  const more = expanded ? pages.hasNextPage : column.has_more
  const filteredCount = filtered ? items.length : pageData[0]?.filtered_count ?? column.filtered_count
  const showRatio = filtered || filteredCount !== count
  const canCreate = !backlog && !!create && hasProjectPermission(project, 'issue.create') &&
    column.statuses.some((status) => status.category === 'TODO')
  const canMove = !backlog && hasProjectPermission(project, 'issue.transition')
  const title = locale === 'en' ? column.name_en || column.name : column.name
  const tone = column.statuses[0]?.category ?? 'TODO'
  const icon = column.statuses[0] ? statusTone(column.statuses[0]) : 'todo'
  const emptyLabel = showRatio ? 'matches' : backlog ? 'empty' : tone === 'DONE' ? 'emptyDone'
    : tone === 'IN_PROGRESS' && icon !== 'review' ? 'emptyProgress' : 'empty'
  const EmptyIcon = showRatio ? SearchX : Inbox
  function jump(button: HTMLButtonElement, direction: 'previousElementSibling' | 'nextElementSibling') {
    const neighbor = button.closest('.board-column')?.[direction]
    neighbor?.querySelector<HTMLElement>('.column-scroll')?.focus({ preventScroll: true })
    neighbor?.scrollIntoView({ block: 'nearest', inline: 'start' })
  }
  function loadMore() {
    setExpanded(true)
    return pages.fetchNextPage()
  }
  useEffect(() => {
    if (!filtered || !more || pages.isFetching || pages.isError) return
    setExpanded(true)
    void pages.fetchNextPage()
  }, [filtered, more, pages.isFetching, pages.isError, pages.fetchNextPage])

  return <section ref={setNodeRef} className={'board-column tone-' + tone + (target ? ' target-' + target : '') +
    (isOver && target ? ' is-over' : '')} aria-label={title} data-column-id={column.id} data-column={tone}>
    <header className={'board-column-head column-' + icon}>
      <StatusIcon tone={icon} size={17} />
      <h2>{title}</h2>
      <span className="column-count" title={showRatio ? t('matchingCount') : undefined}>
        {showRatio ? filteredCount.toLocaleString(locale) + ' / ' : ''}{count.toLocaleString(locale)}
      </span>
      {(previous || next) && <div className="column-jump">
        {previous && <button className="icon-button" type="button" aria-label={t('jump') + ' · ' + previous}
          title={previous} onClick={e => jump(e.currentTarget,'previousElementSibling')}>
          <ChevronLeft size={17} aria-hidden />
        </button>}
        {next && <button className="icon-button" type="button" aria-label={t('jump') + ' · ' + next}
          title={next} onClick={e => jump(e.currentTarget,'nextElementSibling')}>
          <ChevronRight size={17} aria-hidden />
        </button>}
      </div>}
    </header>
    {!backlog && (column.wip_min!==null || column.wip_max!==null) &&
      <div className={'board-wip'+(column.wip_warning?' warning':'')} role={column.wip_warning?'status':undefined}>
        {column.wip_warning && <TriangleAlert size={15} aria-hidden/>}
        WIP {column.wip_count} · {column.wip_min??0}–{column.wip_max??'∞'}{column.wip_warning && ' · '+t('exceeded')}
      </div>}
    {target && target !== 'source' && <div className="drop-message">
      {t(target === 'available' ? 'canDrop' : target === 'blocked' ? 'disabled' : 'checking')}
    </div>}
    <div className="column-scroll" role="region" aria-label={t('column') + ' · ' + title} tabIndex={0}>
      {groupCards(items,grouping).map(group=><Fragment key={group.id}>
        {grouping!=='NONE' && <h3 className="board-lane">{group.name || t('other')}</h3>}
        {group.items.map((issue) => <Card issue={issue} key={issue.id} column={column} items={group.items} allowed={canMove} />)}
      </Fragment>)}
      {!items.length && !pages.isFetching && !pages.isError && (!canCreate || showRatio) && <p className="column-empty">
        <EmptyIcon size={20} aria-hidden />{t(emptyLabel)}
      </p>}
      {pages.isError && <Problem reason={pages.error} retry={() => void pages.refetch()} />}
      {more && <More list={{
        hasNextPage: more, isFetchingNextPage: pages.isFetchingNextPage, fetchNextPage: loadMore,
      }} />}
      {canCreate && <QuickCreate project={project} />}
    </div>
  </section>
}

function BoardGrid({ board, project, filter, resource }: {
  board: BoardData; project: ProjectDetail; filter: BoardFilter; resource: string
}) {
  const { move } = useIssues()
  const t = useText(boardText)
  const { locale } = useLocale()
  const [active, setActive] = useState<Dragging | null>(null)
  const track = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  useEffect(() => {
    const grid = track.current
    if (!grid) return
    const observer = new ResizeObserver(() => setOverflow(grid.scrollWidth > grid.clientWidth + 2))
    observer.observe(grid)
    return () => observer.disconnect()
  }, [board.columns.length])
  const names = overflow ? board.columns.map(c => locale === 'en' ? c.name_en || c.name : c.name) : []
  const {rankable,rank,backlog} = useCardActions()
  const canMove = !backlog && hasProjectPermission(project,'issue.transition')
  const transitions = usePages<Transition>('/issues/' + (active?.issue.id ?? '') + '/transitions', !!active && canMove)
  const allowed = useMemo(() => active ? allowedTargets(active.column, board.columns, transitions.items) : new Set<string>(),
    [active, board.columns, transitions.items])
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 7 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 230, tolerance: 7 } }),
  )

  function target(column: ColumnData): Target {
    if (!active) return null
    if (active.column === column.id) return 'source'
    if (!canMove) return 'blocked'
    if (transitions.isPending) return 'pending'
    return allowed.has(column.id) ? 'available' : 'blocked'
  }
  // A fast release can precede the next overlay render. Rank by the actual
  // release point, in the same client coordinates as the card rectangles.
  const release = useRef<number | null>(null)
  useEffect(() => {
    const mouse = (event: MouseEvent) => { release.current = event.clientY }
    const touch = (event: TouchEvent) => { release.current = event.changedTouches[0]?.clientY ?? null }
    window.addEventListener('mouseup', mouse, true)
    window.addEventListener('touchend', touch, true)
    return () => {
      window.removeEventListener('mouseup', mouse, true)
      window.removeEventListener('touchend', touch, true)
    }
  }, [])
  function begin(event: DragStartEvent) {
    release.current = null
    const data = event.active.data.current
    if (data?.issue && data.column) setActive({ issue: data.issue as Issue, column: data.column as string })
  }
  function end(event: DragEndEvent) {
    if (!active) return
    const to = board.columns.find((column) => column.id === event.over?.id)
    const destination = to && target(to)
    setActive(null)
    if (to && destination==='source' && rankable) {
      const pos=event.active.rect.current.translated
      const dropY = release.current ?? (pos ? pos.top + pos.height / 2 : null)
      if(dropY === null) return
      const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-column-id="'+to.id+'"] [data-card-id]'))
        .filter(card=>card.dataset.lane===(active.issue.lane?.id??''))
      const next=cards[cards.findIndex(card=>card.dataset.cardId===active.issue.id)+1]?.dataset.cardId??null
      const before = cards.find(card=>{
        const rect = card.getBoundingClientRect()
        return card.dataset.cardId!==active.issue.id && dropY < rect.top + rect.height / 2
      })?.dataset.cardId??null
      if(next!==before) rank(active.issue.id,before,backlog)
      return
    }
    if (!to || (destination !== 'available' && destination !== 'pending')) return
    move({ issue: active.issue, targets: to.statuses.map((status) => status.id), auto: true })
  }
  const announcements = {
    onDragStart: () => t('dragging') + ' ' + (active?.issue.key ?? ''),
    onDragOver: () => undefined,
    onDragEnd: ({ over }: DragEndEvent) => {
      const selected = board.columns.find(({ id }) => id === over?.id)
      return selected ? t('dropped') + ' ' + (locale === 'en' ? selected.name_en : selected.name) : t('cancelled')
    },
    onDragCancel: () => t('cancelled'),
  }
  return <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={begin}
    onDragEnd={end} onDragCancel={() => setActive(null)}
    accessibility={{ announcements, screenReaderInstructions: { draggable: t('instructions') } }}>
    {active && transitions.isError && <Problem reason={transitions.error} />}
    <div ref={track} className={'board-columns' + (active ? ' dragging-card' : '')} role="region" aria-label={t('columns')} tabIndex={0}>
      {board.columns.map((column, i) => <Column key={column.id} column={column} project={project}
        previous={names[i - 1]} next={names[i + 1]}
        resource={resource} target={target(column)} filter={filter} />)}
    </div>
    <DragOverlay dropAnimation={null}>
      {active && <div className="board-card board-overlay">
        <CardContent issue={active.issue} multi={false} allowed={false} overlay />
      </div>}
    </DragOverlay>
  </DndContext>
}

export default function Board({ project, backlog, onLayout }: {
  project: ProjectDetail
  backlog: boolean
  onLayout: (state: { id: string; backlog: boolean }) => void
}) {
  const { session, key, api, path: sitePath } = useSite()
  const navigate = useNavigate()
  const t = useText(boardText)
  const search = useText(searchText)
  const label = useCatalogLabel()
  const [params, setParams] = useSearchParams()
  const boardId = params.get('board_id') ?? project.board_id
  const allowed = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(boardId)
  const choices = usePages<BoardRef>('/projects/'+project.id+'/boards')
  const [editor,setEditor] = useState<{board:BoardData;create:boolean}|null>(null)
  const manage = hasProjectPermission(project,'board.manage')
  const sprintId=backlog ? null : params.get('sprint_id')
  const [placement,setPlacement]=useState<Issue|null>(null)
  const searchTerm = useDebounced(params.get('q')?.trim()??'')
  const quick = params.get('quick_filter_ids')?.split(',').filter(Boolean)??[]
  const group = params.get('group_by') as BoardLayout['swimlanes']|'VERSION'|null
  const options = new URLSearchParams()
  if (backlog) {
    options.set('view','BACKLOG')
    if (searchTerm) options.set('q',searchTerm)
  }
  if(sprintId && !backlog) options.set('sprint_id',sprintId)
  if(quick.length) options.set('quick_filter_ids',quick.join(','))
  if(group) options.set('group_by',group)
  const path = '/boards/' + encodeURIComponent(boardId)
  const resource = path + (options.size?'?'+options:'')
  const invalidate = useInvalidate()
  const reload = ()=>invalidate(path, '/projects/'+project.id+'/boards')
  const order = useCommand(reload)
  function select(id:string) {
    setEditor(null)
    setPlacement(null)
    order.reset()
    navigate(sitePath(boardRoute(project, new URLSearchParams({ board_id: id }), 'board')))
  }
  const board = useQuery({
    queryKey: [...key, resource], queryFn: ({ signal }) => api.request<BoardData>(resource, { signal }), enabled: allowed,
  })
  const filter = {
    text: params.get('q') ?? '', assignee: params.get('assignee') ?? '', priority: params.get('priority') ?? '',
  }
  const mine = filter.assignee === session.user.id
  const data = board.data?.home_project_id===project.id ? board.data : undefined
  const supportsBacklog = data?.kind === 'SCRUM' || !!data?.layout.backlog
  useEffect(() => {
    if (data?.id && data.id !== project.board_id) onLayout({ id: data.id, backlog: supportsBacklog })
  }, [data?.id, project.board_id, supportsBacklog, onLayout])
  const filtered = !!(filter.text || filter.assignee || filter.priority || quick.length || group || ((backlog || sprintId) && board.isError))
  const toolbar = useRef<HTMLDivElement>(null)
  const assignee = filter.assignee === 'empty' ? t('noAssignee')
    : !mine && project.members.find(person => person.id === filter.assignee)?.name
  const priority = project.priorities.find(entry => entry.code === filter.priority)
  const selection = [assignee, priority && label(priority)].filter(Boolean).join(' · ')
  const grouping = group ?? data?.layout.swimlanes
  function reset() {
    toolbar.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus({ preventScroll: true })
    navigate(sitePath(boardRoute(project, new URLSearchParams({ board_id: boardId }),
      backlog && board.isSuccess ? 'backlog' : 'board', board.isSuccess ? sprintId ?? undefined : undefined)), { replace: true })
  }
  function change(field: string, value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set(field, value)
    else next.delete(field)
    setParams(next, { replace: true })
  }
  function chooseSprint(value:string) {
    setPlacement(null)
    order.reset()
    navigate(sitePath(boardRoute(project, params, value === 'BACKLOG' ? 'backlog' : 'board', value)))
  }
  if (!allowed || (board.isSuccess && !data)) return <Problem reason={{ status: 404 }} />

  return <section className="board" aria-label={t('title')}>
    <div className="board-tools">
      <div className="board-picker">
        <div className="board-select">
          <Columns3 size={16} aria-hidden />
          <select className="control" aria-label={t('choose')} title={data?.name} value={boardId} onChange={e=>select(e.target.value)}>
            {!choices.items.some(b=>b.id===boardId) && <option value={boardId}>{data?.name??t('title')}</option>}
            {choices.items.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <ChevronDown size={15} aria-hidden />
        </div>
        <More list={choices}/>
        {data && !project.archived_at && <Favorite kind="board" item={data} />}
        {data && <ReportButton kind="BOARD" id={data.id} name={data.name} columns={data.columns.map(c=>({id:c.id,name:label(c)}))} unit={data.estimate_unit} velocity={data.kind==='SCRUM'} quick={data.quick_filters.filter(f=>quick.includes(f.id))}/>}
        {data?.layout.backlog && <div className="board-switch">
          <button className="button" type="button" aria-pressed={!backlog} onClick={()=>chooseSprint('')}>{t('live')}</button>
          <button className="button" type="button" aria-pressed={backlog} onClick={()=>chooseSprint('BACKLOG')}>{t('backlog')}</button>
        </div>}
        {manage && data && <div className="board-manage">
          <button type="button" className="icon-button" title={t('configure')} aria-label={t('configure')} onClick={()=>setEditor({board:data,create:false})}><Settings2 size={18}/></button>
          <button type="button" className="icon-button" title={t('create')} aria-label={t('create')} onClick={()=>setEditor({board:data,create:true})}><Plus size={19}/></button>
        </div>}
      </div>
      <div className="board-toolbar" ref={toolbar}>
        <SearchBox label={t('find')} value={filter.text} clear={t('clearSearch')} onChange={(value) => change('q', value)} />
        <button aria-label={t('mine')} title={t('mine')} className={'button board-mine ' + (mine ? 'mine' : '')} type="button" aria-pressed={mine}
          onClick={() => change('assignee', mine ? '' : session.user.id)}>
          {mine ? <Check size={16} aria-hidden /> : <UserRound size={16} aria-hidden />}<span>{t('mine')}</span>
        </button>
        <Dropdown className="list-filter-menu" label={t('filters')} buttonClass={selection ? 'button mine' : 'button'} trigger={<>
          <Filter size={15} aria-hidden /><span>{t('shortFilters')}</span>
          <ChevronDown size={14} aria-hidden />
        </>}>
          {() => <>
            <label className="field">{search('assignee')}
              <select className="control" value={filter.assignee} onChange={(event) => change('assignee', event.target.value)}>
                <option value="">{t('team')}</option><option value="empty">{t('noAssignee')}</option>
                {project.members.map((person) => <option value={person.id} key={person.id}>{person.name}</option>)}
              </select>
            </label>
            <label className="field">{search('priority')}
              <select className="control" value={filter.priority} onChange={(event) => change('priority', event.target.value)}>
                <option value="">{search('all')}</option>
                {project.priorities.map((entry) => <option key={entry.id} value={entry.code}>{label(entry)}</option>)}
              </select>
            </label>
          </>}
        </Dropdown>
        {data && <div className={'board-select board-grouping' + (grouping !== 'NONE' ? ' active' : '')}>
          <Layers size={16} aria-hidden />
          <select className="control board-groups" aria-label={t('swimlanes')} title={t('swimlanes')} value={grouping} onChange={e=>change('group_by',e.target.value===data.layout.swimlanes?'':e.target.value)}>
            {backlog&&<option value="VERSION">{t('VERSION')}</option>}
            {(['NONE','ASSIGNEE','EPIC','QUERY'] as const).map(k=>k!=='QUERY'||data.layout.swimlanes==='QUERY'||data.layout.lanes.length ?
              <option key={k} value={k}>{k==='NONE'?t('flat'):t(k)}</option>:null)}
          </select>
          <ChevronDown size={15} aria-hidden />
        </div>}
        {filtered && <button type="button" className="icon-button board-reset" title={t('reset')} aria-label={t('reset')}
          onClick={reset}><X size={16} aria-hidden /></button>}
      </div>
    </div>
    {(selection || !!data?.quick_filters.length) && <div className="board-presets">
      {selection && <span className="board-selection">{selection}</span>}
      {data?.quick_filters.map(f=><button type="button" key={f.id} aria-pressed={quick.includes(f.id)} className={'button'+(quick.includes(f.id)?' mine':'')}
        onClick={()=>change('quick_filter_ids',(quick.includes(f.id)?quick.filter(id=>id!==f.id):[...quick,f.id]).join(','))}>
          {quick.includes(f.id)&&<Check size={15}/>} {f.name}
      </button>)}
    </div>}
    {data?.unmapped_statuses?.length ? <p className="board-diagnostic">{t('unmapped')} · {data.unmapped_statuses.map(s=>label(s)).join(', ')}</p> : null}
    {choices.isError && <Problem reason={choices.error} retry={()=>void choices.refetch()}/>}
    {board.isPending && <Loading />}
    {board.isError && <Problem reason={board.error} retry={() => void board.refetch()} />}
    {order.isError && <Problem reason={order.error} retry={()=>{order.reset(); void reload()}}/>}
    {data?.kind==='SCRUM' && <Suspense fallback={<Loading/>}>
      <SprintPanel key={data.id} board={data} value={backlog?'BACKLOG':sprintId??''} select={chooseSprint}
        canManage={hasProjectPermission(project,'sprint.manage')} issue={placement} clear={()=>setPlacement(null)}/>
    </Suspense>}
    {data && <BoardActions.Provider value={{
      layout:data.layout, backlog, grouping:group??data.layout.swimlanes, busy:order.isPending,
      editable:hasProjectPermission(project,'issue.edit'),rankable:hasProjectPermission(project,'board.rank'),
      split: backlog && hasProjectPermission(project,'issue.create') && (data.kind==='SCRUM'||hasProjectPermission(project,'board.rank'))
        ? {id:data.id,version:data.version,canPlan:data.kind==='SCRUM' && hasProjectPermission(project,'sprint.manage')} : undefined,
      place: data.kind==='SCRUM' && hasProjectPermission(project,'sprint.manage')?setPlacement:undefined,
      rank:(issue_id,before_issue_id,in_backlog)=>order.mutate({
        path:path+'/rank',options:{method:'PUT',version:data.version,body:{issue_id,before_issue_id,in_backlog: data.kind==='KANBAN' && in_backlog}},
      },{onError:()=>void reload()}),
    }}>
      <BoardGrid key={resource} board={data} project={project} filter={filter} resource={resource} />
    </BoardActions.Provider>}
    {manage && editor && data && <Suspense fallback={<Loading/>}>
      <BoardSettings initial={editor.board} current={data} create={editor.create} close={()=>setEditor(null)} saved={select}/>
    </Suspense>}
  </section>
}
