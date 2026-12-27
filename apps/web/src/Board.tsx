import {
  DndContext, DragOverlay, MouseSensor, pointerWithin, TouchSensor, useDraggable, useDroppable, useSensor,
  useSensors, type DragEndEvent, type DragStartEvent,
} from '@dnd-kit/core'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import {
  CalendarDays, Check, ChevronDown, Ellipsis, Filter, Flag, LoaderCircle, UserRound, X,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { Issue, ProjectDetail, Transition } from '../../../packages/contracts/src/types.js'
import { allowedTargets, matchesCard, uniqueCards, type BoardFilter } from './board-model'
import { boardText } from './board-text'
import { Loading } from './frame'
import { IssueLink, useIssues } from './issue-context'
import { issueText } from './issue-text'
import { Due, Priority, QuickCreate, StatusBadge, TypeIcon } from './IssueParts'
import { useLocale, useText } from './locale'
import { Favorite, useCatalogLabel } from './project-context'
import { hasProjectPermission } from './projects'
import type { Board as BoardData, BoardColumn as ColumnData } from './read-models'
import { searchText } from './search-text'
import { Avatar, Dropdown, More, Problem, SearchBox } from './ui'
import { usePages, useSite } from './work-context'
import './styles/board.css'

interface Dragging {
  issue: Issue
  column: string
}

function CardContent({ issue, multi, allowed, overlay = false }: {
  issue: Issue; multi: boolean; allowed: boolean; overlay?: boolean
}) {
  const { move, moving } = useIssues()
  const t = useText(boardText)
  const task = useText(issueText)
  const title = <><span className="sr-only">{issue.key} · </span>{issue.summary}</>
  const busy = moving === issue.id
  return <>
    <div className="board-card-head">
      <TypeIcon type={issue.type} />
      <span className="issue-key">{issue.key}</span>
      {issue.flagged && <Flag size={14} fill="currentColor" aria-label={task('flagged')} className="flag-mark" />}
      {allowed && !overlay && <button className="icon-button card-options" type="button" disabled={busy}
        aria-label={t('move') + ' · ' + issue.key} title={t('move')}
        onMouseDown={(event) => event.stopPropagation()} onTouchStart={(event) => event.stopPropagation()}
        onClick={() => move({ issue })}>
        <Ellipsis size={18} aria-hidden />
      </button>}
    </div>
    {overlay ? <span className="card-title">{title}</span> :
      <IssueLink className="card-title" issueKey={issue.key}>{title}</IssueLink>}
    {multi && <div className="board-card-status"><StatusBadge status={issue.status} /></div>}
    <div className="board-card-details">
      <Priority priority={issue.priority} text={false} />
      {issue.due_date && <Due value={issue.due_date} done={issue.status.category === 'DONE'} icon={CalendarDays} />}
      <span className="card-person" title={issue.assignee?.name ?? task('unassigned')}>
        <span className="sr-only">{task('assignee_id')} · {issue.assignee?.name ?? task('unassigned')}</span>
        {issue.assignee ? <Avatar size="small" name={issue.assignee.name} id={issue.assignee.id} />
          : <span className="empty-avatar"><UserRound size={14} aria-hidden /></span>}
      </span>
    </div>
    {busy && <span className="moving-label" role="status"><LoaderCircle className="spin" size={14} aria-hidden />{t('pending')}</span>}
  </>
}

function Card({ issue, column, allowed }: { issue: Issue; column: ColumnData; allowed: boolean }) {
  const { moving } = useIssues()
  const disabled = !allowed || !!moving
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: issue.id, data: { issue, column: column.id }, disabled,
  })
  return <article ref={setNodeRef} className={'board-card' + (isDragging ? ' dragging' : '') + (disabled ? '' : ' movable')}
    aria-busy={moving === issue.id} data-card-key={issue.key} {...listeners}>
    <CardContent issue={issue} multi={column.statuses.length > 1} allowed={allowed} />
  </article>
}

type Target = 'available' | 'blocked' | 'pending' | 'source' | null

function Column({ column, project, filter, target, resource }: {
  column: ColumnData; project: ProjectDetail; filter: BoardFilter; target: Target; resource: string
}) {
  const t = useText(boardText)
  const { locale } = useLocale()
  const { key, api } = useSite()
  const { setNodeRef, isOver } = useDroppable({ id: column.id, disabled: target === 'source' })
  const filtered = Boolean(filter.assignee || filter.text || filter.priority)
  const [expanded, setExpanded] = useState(false)
  const pagePath = resource + '?column_id=' + encodeURIComponent(column.id)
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
  const canCreate = hasProjectPermission(project, 'issue.create') &&
    column.statuses.some((status) => status.category === 'TODO')
  const canMove = hasProjectPermission(project, 'issue.transition')
  const title = locale === 'en' ? column.name_en || column.name : column.name
  const tone = column.statuses[0]?.category ?? 'TODO'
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
    (isOver && target ? ' is-over' : '')} aria-label={title} data-column={tone}>
    <header className="board-column-head">
      <span className="column-dot" aria-hidden />
      <h2>{title}</h2>
      <span className="column-count">{filtered ? items.length.toLocaleString(locale) + ' / ' : ''}{count.toLocaleString(locale)}</span>
    </header>
    {target && target !== 'source' && <div className="drop-message">
      {t(target === 'available' ? 'canDrop' : target === 'blocked' ? 'disabled' : 'checking')}
    </div>}
    <div className="column-scroll" role="region" aria-label={t('column') + ' · ' + title} tabIndex={0}>
      {items.map((issue) => <Card issue={issue} key={issue.id} column={column} allowed={canMove} />)}
      {!items.length && !pages.isFetching && !pages.isError && <p className="column-empty">
        {t(filtered ? 'matches' : 'empty')}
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
  const transitions = usePages<Transition>('/issues/' + (active?.issue.id ?? '') + '/transitions', !!active)
  const allowed = useMemo(() => active ? allowedTargets(active.column, board.columns, transitions.items) : new Set<string>(),
    [active, board.columns, transitions.items])
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 7 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 230, tolerance: 7 } }),
  )

  function target(column: ColumnData): Target {
    if (!active) return null
    if (active.column === column.id) return 'source'
    if (transitions.isPending) return 'pending'
    return allowed.has(column.id) ? 'available' : 'blocked'
  }
  function begin(event: DragStartEvent) {
    const data = event.active.data.current
    if (data?.issue && data.column) setActive({ issue: data.issue as Issue, column: data.column as string })
  }
  function end(event: DragEndEvent) {
    if (!active) return
    const to = board.columns.find((column) => column.id === event.over?.id)
    const destination = to && target(to)
    setActive(null)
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
    <div className={'board-columns' + (active ? ' dragging-card' : '')} role="region" aria-label={t('title')} tabIndex={0}>
      {board.columns.map((column) => <Column key={column.id} column={column} project={project}
        resource={resource} target={target(column)} filter={filter} />)}
    </div>
    <DragOverlay dropAnimation={null}>
      {active && <div className="board-card board-overlay">
        <CardContent issue={active.issue} multi={false} allowed={false} overlay />
      </div>}
    </DragOverlay>
  </DndContext>
}

export default function Board({ project }: { project: ProjectDetail }) {
  const { session, key, api } = useSite()
  const t = useText(boardText)
  const search = useText(searchText)
  const label = useCatalogLabel()
  const [params, setParams] = useSearchParams()
  const boardId = params.get('board_id') ?? project.board_id
  const allowed = !!boardId && boardId === project.board_id
  const resource = '/boards/' + encodeURIComponent(boardId)
  const board = useQuery({
    queryKey: [...key, resource], queryFn: ({ signal }) => api.request<BoardData>(resource, { signal }), enabled: allowed,
  })
  const filter = {
    text: params.get('q') ?? '', assignee: params.get('assignee') ?? '', priority: params.get('priority') ?? '',
  }
  const mine = filter.assignee === session.user.id
  const filtered = !!(filter.text || filter.assignee || filter.priority)
  function change(field: string, value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set(field, value)
    else next.delete(field)
    setParams(next, { replace: true })
  }
  if (!allowed) return <Problem reason={{ status: 404 }} />

  return <section className="board" aria-label={t('title')}>
    <div className="page-toolbar board-toolbar">
      <SearchBox label={t('find')} value={filter.text} clear={t('clearSearch')} onChange={(value) => change('q', value)} />
      <button className={'button ' + (mine ? 'mine' : '')} type="button" aria-pressed={mine}
        onClick={() => change('assignee', mine ? '' : session.user.id)}>
        {mine ? <Check size={16} aria-hidden /> : <UserRound size={16} aria-hidden />}{t('mine')}
      </button>
      <Dropdown className="list-filter-menu" label={t('filters')} side="start" trigger={<>
        <Filter size={15} aria-hidden />{t('filters')}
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
      {board.isSuccess && !project.archived_at && <Favorite kind="board" item={board.data} />}
      {filtered && <button type="button" className="icon-button" title={t('reset')} aria-label={t('reset')}
        onClick={() => setParams({ board_id: boardId }, { replace: true })}><X size={16} aria-hidden /></button>}
    </div>
    {board.isPending && <Loading />}
    {board.isError && <Problem reason={board.error} retry={() => void board.refetch()} />}
    {board.isSuccess && <BoardGrid key={boardId} board={board.data} project={project} filter={filter} resource={resource} />}
  </section>
}
