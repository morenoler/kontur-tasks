import { Temporal } from '@js-temporal/polyfill'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Copy,
  LayoutDashboard,
  ListFilter,
  LockKeyhole,
  Plus,
  RefreshCw,
  Save,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom'
import type {
  Dashboard,
  DashboardSummary,
  DashboardWidget as Widget,
} from '../../../packages/contracts/src/dashboards.js'
import { DashboardProperties, RemoveDashboard } from './DashboardProperties'
import { DashboardReview } from './DashboardReview'
import { DashboardWidget } from './DashboardWidget'
import { DashboardWidgetForm } from './DashboardWidgetForm'
import { moveWidget } from './analytics-model'
import {
  layoutChanged,
  layoutDraft,
  widgetsToSave,
  type LayoutDraft,
  type LayoutRow,
} from './dashboard-layout'
import { dashboardText } from './dashboard-text'
import { Loading } from './frame'
import { failure } from './identity'
import { common, useText, useTitle } from './locale'
import { canReadTeam } from './organization'
import { ProjectMark, useProjects } from './project-context'
import { Blank, Cancel, Dialog, More, Problem } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import './styles/analytics.css'
import './styles/dashboards.css'

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i

function Directory() {
  const { path, tenant } = useSite()
  const t = useText(dashboardText)
  const [params] = useSearchParams()
  const project = params.get('project_id')
  const projectId = project && uuid.test(project) ? project : undefined
  const [create, show] = useState(false)
  const pages = usePages<DashboardSummary>(
    '/dashboards?limit=100' + (projectId ? '&project_id=' + projectId : ''),
  )
  const target = projectId ? pages.items.find((d) => d.is_default) : undefined
  const { items: projects } = useProjects()
  const projectById = new Map(projects.map((p) => [p.id, p]))
  const { fetchNextPage, hasNextPage, isFetching, isError } = pages
  useEffect(() => {
    if (projectId && !target && !isFetching && !isError && hasNextPage) void fetchNextPage()
  }, [projectId, target, isFetching, isError, hasNextPage, fetchNextPage])
  useTitle(t('dashboards'))
  if (project && !projectId) return <Problem reason={{ status: 404 }} />
  if (pages.isError) return <Problem reason={pages.error} retry={() => void pages.refetch()} />
  if (target) return <Navigate replace to={path('/dashboards/' + target.id)} />
  return (
    <section className="page dashboard-home">
      <header className="page-head">
        <div className="dashboard-directory-title">
          <h1>{t('dashboards')}</h1>
          {!pages.hasNextPage && pages.items.length > 0 && (
            <span className="badge">{pages.items.length}</span>
          )}
        </div>
        {canReadTeam(tenant.role) && (
          <button className="button primary" type="button" onClick={() => show(true)}>
            <Plus size={16} aria-hidden />
            {t('create')}
          </button>
        )}
      </header>
      {projectId && (
        <Link to={path('/dashboards')} className="dashboard-back">
          <ArrowLeft size={16} aria-hidden />
          {t('all')}
        </Link>
      )}
      {pages.isPending ? (
        <Loading />
      ) : pages.items.length ? (
        <>
          <div className="dashboard-columns" aria-hidden>
            <span>{t('name')}</span>
            <span>{t('project')}</span>
            <span>{t('access')}</span>
            <span>{t('myRole')}</span>
          </div>
          <ul className="dashboard-cards">
            {pages.items.map((d) => {
              const project = d.project_id ? projectById.get(d.project_id) : undefined
              const Icon =
                d.visibility === 'PRIVATE'
                  ? LockKeyhole
                  : d.visibility === 'PROJECT'
                    ? LayoutDashboard
                    : Users
              return (
                <li key={d.id}>
                  <Link to={path('/dashboards/' + d.id)}>
                    <div className="dashboard-identity">
                      {project ? (
                        <ProjectMark project={project} />
                      ) : (
                        <span className="dashboard-tile">
                          <Icon size={19} aria-hidden />
                        </span>
                      )}
                      <div>
                        <h2>{d.name}</h2>
                        {d.is_default && <span className="small muted">{t('default')}</span>}
                      </div>
                    </div>
                    <span className="dashboard-project">
                      <span className="sr-only">{t('project')} </span>
                      {project ? (
                        <>
                          {project.name}
                          {project.name !== project.key && (
                            <span className="dashboard-project-key">{project.key}</span>
                          )}
                        </>
                      ) : (
                        '—'
                      )}
                    </span>
                    <span className="dashboard-access">
                      <Icon size={15} aria-hidden />
                      {t(d.visibility)}
                    </span>
                    <span className="dashboard-role">
                      <span className="sr-only">{t('myRole')} </span>
                      {t(d.role)}
                    </span>
                    <ChevronRight className="dashboard-open" size={17} aria-hidden />
                  </Link>
                </li>
              )
            })}
          </ul>
          <More list={pages} />
        </>
      ) : (
        <Blank
          icon={LayoutDashboard}
          title={t('empty')}
          hint={canReadTeam(tenant.role) ? t('hint') : undefined}
        />
      )}
      {create && <DashboardProperties mode="create" projectId={projectId} close={() => show(false)} />}
    </section>
  )
}

type Action = 'copy' | 'settings' | 'remove' | 'discard'
function DashboardPage({ dashboard: data, syncProblem }: { dashboard: Dashboard; syncProblem?: ReactNode }) {
  const { path, key, notify, session, tenant } = useSite()
  const project = useProjects().items.find((item) => item.id === data.project_id)
  const cache = useQueryClient()
  const t = useText(dashboardText)
  const text = useText(common)
  const reload = useInvalidate()
  const [draft, setDraft] = useState<LayoutDraft>()
  const saveButton = useRef<HTMLButtonElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const filterInput = useRef<HTMLInputElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const wasEditing = useRef(false)
  const editingLayout = !!draft
  const [action, show] = useState<Action>()
  const [editor, edit] = useState<number>()
  const [filter, input] = useState('')
  const [temporary, apply] = useState('')
  const [generation, update] = useState(0)
  const resource = '/dashboards/' + data.id
  const today = Temporal.Now.plainDateISO(session.user.timezone).toString()
  useTitle(data.name)
  const rows = draft?.rows ?? layoutDraft(data).rows
  const dirty = !!draft && layoutChanged(draft)
  const save = useCommand<Dashboard>(async (next) => {
    cache.setQueryData([...key, resource], next)
    setDraft(undefined)
    await reload('/dashboards?')
    notify(t('saved'))
  })
  const status = failure(save.error).status
  const newlyHidden =
    draft &&
    data.widgets.some(
      (w) => 'restricted' in w && draft.base.some((row) => row.key === w.id && !('restricted' in row.slot)),
    )
  const conflict = !!draft && (draft.version !== data.version || status === 412 || newlyHidden)
  const editGranted = data.role !== 'VIEW'
  const owner = data.role === 'OWNER'
  const editLabel = owner && !data.is_default ? 'settings' : 'rename'
  const editing = editor !== undefined ? rows[editor]?.slot : undefined
  function change(next: LayoutRow[]) {
    if (!draft || save.isPending || (conflict && editor === undefined)) return
    save.reset()
    setDraft({ ...draft, rows: next })
  }
  function setWidget(slot: Widget) {
    if (editor === undefined) return
    if (editor === rows.length) change([...rows, { slot, key: crypto.randomUUID() }])
    else change(rows.map((r, index) => (index === editor ? { ...r, slot } : r)))
    edit(undefined)
  }
  function discard() {
    setDraft(undefined)
    show(undefined)
    edit(undefined)
    save.reset()
  }
  useEffect(() => {
    if (wasEditing.current === editingLayout) return
    wasEditing.current = editingLayout
    const control = editingLayout
      ? toolbar.current?.querySelector<HTMLButtonElement>('button:enabled')
      : editButton.current
    control?.focus()
  }, [editingLayout])
  useEffect(() => {
    if (!dirty) return
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  // Never render the editor's prior layout after a permission change.
  if (draft && (!editGranted || status === 403 || status === 404))
    return (
      <section className="page">
        <h1>{t('dashboards')}</h1>
        <p role="alert">{t('restrict')}</p>
        <button
          type="button"
          className="button"
          onClick={() => {
            void cache.resetQueries({ queryKey: [...key, resource], exact: true })
          }}
        >
          {t('reload')}
        </button>
      </section>
    )
  // A background read may finish while the widget dialog is open. Let the
  // editor finish the local form before comparing versions, unless redacted.
  if (draft && conflict && (editor === undefined || newlyHidden)) {
    return (
      <DashboardReview
        dashboard={data}
        draft={draft}
        onMerge={(latest, next) => {
          cache.setQueryData([...key, resource], latest)
          discard()
          if (next) {
            setDraft(next)
            notify(t('draftKept'))
          }
          requestAnimationFrame(() => (next ? saveButton : editButton).current?.focus())
        }}
      />
    )
  }
  return (
    <section className="page dashboard-page">
      <div className="dashboard-crumbs">
        <Link className="dashboard-back" to={path('/dashboards')}>
          <ArrowLeft size={15} aria-hidden />
          {t('all')}
        </Link>
        {project && (
          <>
            <ChevronRight size={14} aria-hidden />
            <ProjectMark project={project} size="small" />
            <span>
              {project.name}
              {project.name !== project.key && ' · ' + project.key}
            </span>
          </>
        )}
      </div>
      {syncProblem}
      <div className="dashboard-heading">
        <div>
          <h1>{data.name}</h1>
          <span className="small muted">
            {data.is_default ? t('default') : t(data.visibility)} · {t(data.role)}
          </span>
        </div>
        <div ref={toolbar} className={draft ? 'dashboard-actions editing' : 'dashboard-actions'}>
          {draft ? (
            <>
              <button
                type="button"
                className="button"
                disabled={save.isPending || rows.length >= 24}
                onClick={() => edit(rows.length)}
              >
                <Plus size={16} aria-hidden />
                {t('addWidget')}
              </button>
              <button
                type="button"
                className="button plain"
                disabled={save.isPending}
                onClick={() => (dirty ? show('discard') : discard())}
              >
                {text('cancel')}
              </button>
              <button
                ref={saveButton}
                className="button primary"
                type="button"
                disabled={!dirty || save.isPending || conflict}
                onClick={() =>
                  save.mutate({
                    path: resource,
                    options: {
                      method: 'PUT',
                      version: draft.version,
                      body: { widgets: widgetsToSave(draft) },
                    },
                  })
                }
              >
                <Save size={16} aria-hidden />
                {t('save')}
              </button>
            </>
          ) : (
            <>
              {editGranted && (
                <button
                  type="button"
                  className="button dashboard-secondary"
                  onClick={() => show('settings')}
                  aria-label={t(editLabel)}
                  title={t(editLabel)}
                >
                  <Settings2 size={16} aria-hidden />
                  <span>{t(editLabel)}</span>
                </button>
              )}
              {tenant.role !== 'customer' && (
                <button
                  type="button"
                  className="button dashboard-secondary"
                  onClick={() => show('copy')}
                  aria-label={t('copy')}
                  title={t('copy')}
                >
                  <Copy size={16} aria-hidden />
                  <span>{t('copy')}</span>
                </button>
              )}
              {owner && !data.is_default && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('remove')}
                  title={t('remove')}
                  onClick={() => show('remove')}
                >
                  <Trash2 size={17} aria-hidden />
                </button>
              )}
              {editGranted && (
                <button
                  type="button"
                  className="button primary"
                  ref={editButton}
                  onClick={() => setDraft(layoutDraft(data))}
                >
                  <SlidersHorizontal size={16} aria-hidden />
                  {t('edit')}
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {draft ? (
        <div className="note">
          <p>{t(data.visibility === 'PRIVATE' ? 'draftHint' : 'sharedHint')}</p>
          {rows.length >= 24 && <p>{t('limit')}</p>}
        </div>
      ) : (
        <form
          className="dashboard-filter"
          onSubmit={(e) => {
            e.preventDefault()
            apply(filter.trim())
          }}
        >
          <label htmlFor="dashboard-filter" className="dashboard-filter-label">
            <ListFilter size={17} aria-hidden />
            {t('filter')}
          </label>
          <input
            id="dashboard-filter"
            ref={filterInput}
            className="control"
            maxLength={8192}
            placeholder="assignee = currentUser()"
            value={filter}
            onChange={(e) => input(e.target.value)}
            aria-describedby="dashboard-filter-tip"
          />
          <button
            type="submit"
            className="button dashboard-apply"
            disabled={filter.trim() === temporary}
            title={t('apply')}
            aria-label={t('apply')}
          >
            <span>{t('apply')}</span>
            <ArrowRight size={16} aria-hidden />
          </button>
          {temporary && (
            <button
              type="button"
              className="button plain dashboard-reset"
              title={t('clear')}
              aria-label={t('clear')}
              onClick={() => {
                input('')
                apply('')
                filterInput.current?.focus()
              }}
            >
              <X size={15} aria-hidden />
              <span>{t('clear')}</span>
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            title={t('refresh')}
            aria-label={t('refresh')}
            onClick={() => {
              update((g) => g + 1)
              void reload(resource)
            }}
          >
            <RefreshCw size={17} aria-hidden />
          </button>
          <span className="small muted" id="dashboard-filter-tip">
            {t('filterHint')}
          </span>
        </form>
      )}
      {save.isError && <Problem reason={save.error} />}
      {!rows.length ? (
        <Blank
          icon={LayoutDashboard}
          title={t('noWidgets')}
          hint={!draft && editGranted ? t('noWidgetsHint') : undefined}
        />
      ) : (
        <div className="dashboard-grid" aria-busy={save.isPending}>
          {rows.map(({ slot, key: rowKey }, i) => (
            <DashboardWidget
              key={rowKey + '-' + generation}
              slot={slot}
              temporary={draft ? '' : temporary}
              today={today}
              actions={
                draft && !save.isPending
                  ? {
                      up: i ? () => change(moveWidget(rows, i, -1)) : undefined,
                      down: i + 1 < rows.length ? () => change(moveWidget(rows, i, 1)) : undefined,
                      edit: () => edit(i),
                      remove: () => change(rows.filter((_, index) => index !== i)),
                    }
                  : undefined
              }
            />
          ))}
        </div>
      )}
      {(action === 'settings' || action === 'copy') && (
        <DashboardProperties mode={action} current={data} close={() => show(undefined)} />
      )}
      {action === 'remove' && <RemoveDashboard current={data} close={() => show(undefined)} />}
      {action === 'discard' && (
        <Dialog title={t('discard')} size="small" onClose={() => show(undefined)}>
          <p>{t('discardHint')}</p>
          <div className="dialog-actions">
            <Cancel onClick={() => show(undefined)} />
            <button className="button danger" type="button" onClick={discard}>
              {t('discard')}
            </button>
          </div>
        </Dialog>
      )}
      {editor !== undefined && draft && (!editing || !('restricted' in editing)) && (
        <DashboardWidgetForm
          current={editing}
          projectId={data.project_id ?? undefined}
          close={() => edit(undefined)}
          submit={setWidget}
        />
      )}
    </section>
  )
}

function OpenDashboard({ id }: { id: string }) {
  const { api, key } = useSite()
  const resource = '/dashboards/' + id
  const data = useQuery({
    queryKey: [...key, resource],
    gcTime: 0,
    enabled: uuid.test(id),
    queryFn: ({ signal }) => api.request<Dashboard>(resource, { signal }),
  })
  if (!uuid.test(id)) return <Problem reason={{ status: 404 }} />
  const problem = data.isError && <Problem reason={data.error} retry={() => void data.refetch()} />
  const status = failure(data.error).status
  if (data.isError && (!data.data || (status && status < 500 && status !== 429))) return problem
  if (!data.data) return <Loading />
  return <DashboardPage key={id} dashboard={data.data} syncProblem={problem} />
}
export default function Dashboards() {
  const { id } = useParams()
  return id ? <OpenDashboard id={id} /> : <Directory />
}
