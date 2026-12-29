import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, SlidersHorizontal, BookmarkPlus } from 'lucide-react'
import { lazy, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type {
  ViewBucket,
  ViewKind,
  ViewRecord,
  ViewItems,
  ViewLayout,
} from '../../../packages/contracts/src/views.js'
import { defaultLayout, viewColumns } from '../../../packages/contracts/src/view-layout'
import { usePages, useSite } from './work-context'
import { useText, useLocale } from './locale'
import { Cancel, Dialog, More, Problem } from './ui'
import { Loading } from './frame'
import { viewText } from './view-text'
import { projectQuery, visibleColumns } from './search-model'
import {
  localDay,
  dayLabel,
  monthDays,
  monthStart,
  addDays,
  scheduleDay,
  firstFocus,
  lastFocus,
  moveFocus,
} from './view-dates'
import { ViewOverview, ViewTable } from './ViewOverview'
import './styles/views.css'

const ViewEditor = lazy(() => import('./ViewEditor'))
const Schedule = lazy(() => import('./ViewSchedule'))

type Props = { project: ProjectDetail; kind: ViewKind; children?: ReactNode }
type Visible = Props & { view?: ViewRecord; layout: ViewLayout; date: string; days: string[] }
function useItems(
  project: ProjectDetail,
  kind: ViewKind,
  view: ViewRecord | undefined,
  layout: ViewLayout,
  days: string[],
  bucket?: ViewBucket,
) {
  const { api, key } = useSite()
  const params = new URLSearchParams({ limit: '100' })
  const base = view ? '/views/' + view.id + '/items' : '/projects/' + project.id + '/view-items'
  if (!view) params.set('kind', kind)
  params.set('releases', String(layout.releases))
  params.set('sprints', String(layout.sprints))
  if (days.length) {
    params.set('from', days[0]!)
    params.set('to', days.at(-1)!)
  }
  if (bucket) {
    params.set('dimension', bucket.dimension)
    params.set('value', bucket.value)
  }
  const url = base + '?' + params.toString()
  const query = useInfiniteQuery({
    queryKey: [...key, '/views/items', url, view?.version ?? 0],
    initialPageParam: '',
    queryFn: ({ signal, pageParam }) =>
      api.request<ViewItems>(url + (pageParam ? '&cursor=' + encodeURIComponent(pageParam) : ''), { signal }),
    getNextPageParam: (last) => (last.has_more ? last.next_cursor : null),
    gcTime: 0,
  })
  return { ...query, first: query.data?.pages[0], rows: query.data?.pages.flatMap((p) => p.data) ?? [] }
}
function Drilldown({
  project,
  kind,
  view,
  layout,
  bucket,
  close,
}: Visible & { bucket: ViewBucket; close: () => void }) {
  const query = useItems(project, kind, view, layout, [], bucket)
  return (
    <Dialog title={bucket.name + ' · ' + (query.first?.total ?? bucket.count)} size="wide" onClose={close}>
      {query.isPending ? (
        <Loading />
      ) : query.isError ? (
        <Problem reason={query.error} />
      ) : (
        <>
          <ViewTable rows={query.rows} layout={layout} />
          <More list={query} />
        </>
      )}
      <div className="dialog-actions">
        <Cancel onClick={close} />
      </div>
    </Dialog>
  )
}
function Results(props: Visible) {
  const { project, kind, view, layout, days, children } = props
  const query = useItems(project, kind, view, layout, days)
  const [bucket, select] = useState<ViewBucket | null>(null)
  if (query.isError) return <Problem reason={query.error} retry={() => void query.refetch()} />
  if (!query.first) return <Loading />
  if (kind === 'SUMMARY')
    return (
      <>
        <ViewOverview data={query.first} project={project} select={select} />
        {bucket && <Drilldown {...props} bucket={bucket} close={() => select(null)} />}
        {children}
      </>
    )
  return (
    <>
      {kind === 'LIST' ? (
        <ViewTable rows={query.rows} layout={layout} />
      ) : (
        <Schedule
          kind={kind}
          project={project}
          date={props.date}
          days={days}
          rows={query.rows}
          total={query.first.total}
          layers={query.first.layers}
          today={query.first.today}
          layout={layout}
        />
      )}
      <More list={query} />
    </>
  )
}
function initialLayout(kind: ViewKind, project: ProjectDetail, params: URLSearchParams): ViewLayout {
  if (kind !== 'LIST') return defaultLayout
  const current = visibleColumns(params.get('columns')?.split(',') ?? null)
  const columns = current.flatMap((c) => viewColumns.filter((v) => v === (c === 'due' ? 'due_date' : c)))
  return {
    ...defaultLayout,
    jql: projectQuery(project.key, params),
    columns: columns.length ? columns : defaultLayout.columns,
  }
}
export default function ProjectViews({ project, kind, children }: Props) {
  const t = useText(viewText),
    { locale } = useLocale()
  const { key, api, session } = useSite()
  const [params, setParams] = useSearchParams()
  const id = params.get('view_id')
  const index = usePages<ViewRecord>('/projects/' + project.id + '/views?limit=100')
  const list = index.items.filter((v) => v.kind === kind)
  const route = '/views/' + id
  const single = useQuery({
    queryKey: [...key, route],
    enabled: !!id,
    queryFn: ({ signal }) => api.request<ViewRecord>(route, { signal }),
  })
  const [edit, setEdit] = useState<'new' | 'update' | null>(null)
  const [layers, setLayers] = useState<Partial<Pick<ViewLayout, 'sprints' | 'releases'>>>({})
  const calendar = kind === 'CALENDAR'
  const schedule = calendar || kind === 'TIMELINE'
  const date = scheduleDay(params.get('date')) ?? localDay(session.user.timezone)
  const previous = moveFocus(date, calendar, -1)
  const nextDate = moveFocus(date, calendar, 1)
  const previousLabel = t(calendar ? 'prev' : 'prevWindow')
  const nextLabel = t(calendar ? 'next' : 'nextWindow')
  const days = calendar
    ? monthDays(date)
    : schedule
      ? Array.from({ length: 21 }, (_, i) => addDays(date, i - 4))
      : []
  const view = id ? single.data : undefined
  const valid = !id || (view && view.project_id === project.id && view.kind === kind)
  const layout = { ...(view?.layout ?? initialLayout(kind, project, params)), ...layers }
  function choose(value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set('view_id', value)
    else next.delete('view_id')
    setLayers({})
    setParams(next)
  }
  function focusDay(day: string | null, replace = false) {
    const next = new URLSearchParams(params)
    if (day) next.set('date', day)
    else next.delete('date')
    setParams(next, { replace })
  }
  return (
    <div className={schedule ? 'project-views schedule-views' : 'project-views'}>
      <div className="view-panel">
        <select
          aria-label={t('picker')}
          className="control view-picker"
          value={id ?? ''}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">{t('base')}</option>
          {id && !list.some((v) => v.id === id) && (
            <option value={id}>{valid ? view?.name : t('noAccess')}</option>
          )}
          {list.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name} · {v.visibility === 'PROJECT' ? t('shared') : t('private')}
            </option>
          ))}
        </select>
        <More list={index} />
        {valid && (
          <>
            {view && (
              <button className="button compact" type="button" onClick={() => setEdit('update')}>
                <SlidersHorizontal size={15} aria-hidden />
                {t('settings')}
              </button>
            )}
            <button className="button plain compact" type="button" onClick={() => setEdit('new')}>
              <BookmarkPlus size={15} aria-hidden />
              {t('save')}
            </button>
          </>
        )}
      </div>
      {index.isError && <Problem reason={index.error} />}
      {schedule && valid && (
        <div className="schedule-nav">
          <div className="schedule-period">
            <button
              className="icon-button"
              title={previousLabel}
              aria-label={previousLabel}
              disabled={calendar ? monthStart(date) === previous : date === previous}
              onClick={() => focusDay(previous)}
            >
              <ChevronLeft size={18} aria-hidden />
            </button>
            <strong aria-live="polite">
              {calendar
                ? dayLabel(date, locale, { month: 'long', year: 'numeric' })
                : dayLabel(days[0]!, locale, { day: 'numeric', month: 'short' }) +
                  ' – ' +
                  dayLabel(days.at(-1)!, locale, { day: 'numeric', month: 'short', year: 'numeric' })}
            </strong>
            <button
              className="icon-button"
              title={nextLabel}
              aria-label={nextLabel}
              disabled={calendar ? monthStart(date) === nextDate : date === nextDate}
              onClick={() => focusDay(nextDate)}
            >
              <ChevronRight size={18} aria-hidden />
            </button>
          </div>
          <button type="button" className="button compact schedule-today" onClick={() => focusDay(null)}>
            {t('today')}
          </button>
          <input
            type="date"
            aria-label={t('period')}
            className="control"
            min={firstFocus}
            max={lastFocus}
            value={date}
            onChange={(e) => {
              if (e.target.validity.valid && scheduleDay(e.target.value)) focusDay(e.target.value, true)
            }}
          />
          <div className="schedule-layers" role="group" aria-label={t('layers')}>
            {(['releases', 'sprints'] as const).map((k) => (
              <label key={k} className="view-check">
                <input
                  type="checkbox"
                  checked={layout[k]}
                  onChange={(e) => setLayers({ ...layers, [k]: e.target.checked })}
                />
                {t(k)}
              </label>
            ))}
          </div>
        </div>
      )}
      {!valid ? (
        single.isPending ? (
          <Loading />
        ) : (
          <Problem reason={single.error ?? { status: 404 }} />
        )
      ) : kind === 'LIST' && !id ? (
        children
      ) : (
        <Results
          key={id ?? 'default'}
          project={project}
          view={view}
          kind={kind}
          layout={layout}
          date={date}
          days={days}
        >
          {children}
        </Results>
      )}
      {edit && (
        <ViewEditor
          project={project}
          kind={kind}
          sourceFilter={view?.filter_id}
          initial={edit === 'update' ? view : undefined}
          layout={layout}
          close={() => setEdit(null)}
          select={choose}
        />
      )}
    </div>
  )
}
