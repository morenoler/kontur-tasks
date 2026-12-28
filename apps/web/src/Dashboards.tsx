import { Temporal } from '@js-temporal/polyfill'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  Copy,
  LayoutDashboard,
  LockKeyhole,
  Plus,
  RefreshCw,
  Save,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Users,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom'
import type {
  Dashboard,
  DashboardSummary,
  DashboardWidget as Widget,
} from '../../../packages/contracts/src/dashboards.js'
import { DashboardProperties, RemoveDashboard } from './DashboardProperties'
import { DashboardWidget } from './DashboardWidget'
import { DashboardWidgetForm } from './DashboardWidgetForm'
import { moveWidget, widgetLayout, type Slot } from './analytics-model'
import { dashboardText } from './dashboard-text'
import { Loading } from './frame'
import { failure } from './identity'
import { common, useText, useTitle } from './locale'
import { canReadTeam } from './organization'
import { useProjects } from './project-context'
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
  const names = new Map(projects.map((p) => [p.id, p.key]))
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
        <h1>{t('dashboards')}</h1>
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
          <ul className="dashboard-cards">
            {pages.items.map((d) => {
              const Icon =
                d.visibility === 'PRIVATE'
                  ? LockKeyhole
                  : d.visibility === 'PROJECT'
                    ? LayoutDashboard
                    : Users
              return (
                <li key={d.id}>
                  <Link to={path('/dashboards/' + d.id)}>
                    <div className="dashboard-tile">
                      <Icon size={20} aria-hidden />
                    </div>
                    <div>
                      <h2>{d.name}</h2>
                      <p>
                        {d.is_default ? t('default') : t(d.visibility)}
                        {d.project_id && names.get(d.project_id)
                          ? ' · ' + names.get(d.project_id)
                          : ''} · {t(d.role)}
                      </p>
                    </div>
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

interface Row {
  key: string
  slot: Slot
}
interface Draft {
  version: number
  rows: Row[]
}
type Action = 'copy' | 'settings' | 'remove' | 'discard'
function DashboardPage({ dashboard: data }: { dashboard: Dashboard }) {
  const { path, key, notify, session, tenant } = useSite()
  const cache = useQueryClient()
  const t = useText(dashboardText)
  const text = useText(common)
  const reload = useInvalidate()
  const [draft, setDraft] = useState<Draft>()
  const [action, show] = useState<Action>()
  const [editor, edit] = useState<number>()
  const [filter, input] = useState('')
  const [temporary, apply] = useState('')
  const [generation, update] = useState(0)
  const resource = '/dashboards/' + data.id
  const today = Temporal.Now.plainDateISO(session.user.timezone).toString()
  useTitle(data.name)
  const original = widgetLayout(data.widgets)
  const rows = draft?.rows ?? original.map((slot, i) => ({ slot, key: data.widgets[i]!.id }))
  const dirty = !!draft && JSON.stringify(rows.map((r) => r.slot)) !== JSON.stringify(original)
  const save = useCommand<Dashboard>(async (next) => {
    cache.setQueryData([...key, resource], next)
    setDraft(undefined)
    await reload('/dashboards?')
    notify(t('saved'))
  })
  const conflict = !!draft && (draft.version !== data.version || failure(save.error).status === 412)
  const editGranted = data.role !== 'VIEW'
  const owner = data.role === 'OWNER'
  const editLabel = owner && !data.is_default ? 'settings' : 'rename'
  const editing = editor !== undefined ? rows[editor]?.slot : undefined
  function change(next: Row[]) {
    if (!draft || save.isPending || conflict) return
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
    if (!dirty) return
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  // When visibility changes, never render a prior editor's unredacted draft.
  if (conflict || (draft && !editGranted))
    return (
      <section className="page">
        <h1>{data.name}</h1>
        <p role="alert">{t('conflict')}</p>
        <button
          type="button"
          className="button"
          onClick={() => {
            discard()
            void reload(resource)
          }}
        >
          {t('reload')}
        </button>
      </section>
    )
  return (
    <section className="page dashboard-page">
      <Link className="dashboard-back" to={path('/dashboards')}>
        <ArrowLeft size={15} aria-hidden />
        {t('all')}
      </Link>
      <div className="dashboard-heading">
        <div>
          <h1>{data.name}</h1>
          <span className="small muted">
            {data.is_default ? t('default') : t(data.visibility)} · {t(data.role)}
          </span>
        </div>
        <div className="dashboard-actions">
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
                className="button primary"
                type="button"
                disabled={!dirty || save.isPending}
                onClick={() =>
                  save.mutate({
                    path: resource,
                    options: {
                      method: 'PUT',
                      version: draft.version,
                      body: { widgets: rows.map((r) => r.slot) },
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
                <button type="button" className="button" onClick={() => show('settings')}>
                  <Settings2 size={16} aria-hidden />
                  {t(editLabel)}
                </button>
              )}
              {tenant.role !== 'customer' && (
                <button type="button" className="button" onClick={() => show('copy')}>
                  <Copy size={16} aria-hidden />
                  {t('copy')}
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
                  onClick={() => setDraft({ version: data.version, rows })}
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
          <label className="field">
            {t('filter')}
            <input
              className="control"
              maxLength={8192}
              placeholder="assignee = currentUser()"
              value={filter}
              onChange={(e) => input(e.target.value)}
              aria-describedby="dashboard-filter-tip"
            />
          </label>
          <button type="submit" className="button" disabled={filter.trim() === temporary}>
            {t('apply')}
          </button>
          {temporary && (
            <button
              type="button"
              className="button plain"
              onClick={() => {
                input('')
                apply('')
              }}
            >
              {t('clear')}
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
  if (data.isError) return <Problem reason={data.error} retry={() => void data.refetch()} />
  if (!data.data) return <Loading />
  return <DashboardPage key={id} dashboard={data.data} />
}
export default function Dashboards() {
  const { id } = useParams()
  return id ? <OpenDashboard id={id} /> : <Directory />
}
