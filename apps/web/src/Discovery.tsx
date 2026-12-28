import { useState } from 'react'
import {
  ArrowLeft,
  MessageSquareQuote,
  Columns3,
  GanttChart,
  Grid2X2,
  Lightbulb,
  List,
  Plus,
  Settings2,
} from 'lucide-react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type {
  DiscoveryConfig,
  DiscoveryProject,
  DiscoveryView,
} from '../../../packages/contracts/src/discovery.js'
import {
  ideaOrders,
  ideaStages,
  layouts,
  type DiscoveryLayout,
} from '../../../packages/contracts/src/discovery-options.js'
import type { Idea } from '../../../packages/contracts/src/ideas.js'
import { useText, useTitle } from './locale'
import { Loading } from './frame'
import { useSite, usePages, useDebounced } from './work-context'
import { ProjectMark, useProjectByKey } from './project-context'
import { useServiceQuery, CheckField, SelectField } from './service-common'
import { Blank, SearchBox, More, Problem } from './ui'
import { canReadTeam } from './organization'
import { discoveryText } from './discovery-text'
import { discoveryPath, layoutFromUrl, ideasPath, settingsPath } from './discovery-model'
import Feedback from './Feedback'
import { feedbackPath } from './feedback-model'
import DiscoverySettings from './DiscoverySettings'
import IdeaEditor from './IdeaEditor'
import IdeaLayouts from './IdeaLayouts'
import IdeaDetail from './IdeaDetail'
import IdeaViews, { IdeaFilters } from './IdeaViews'
import './styles/service.css'
import './styles/discovery.css'

function Projects({
  id,
  chosen,
  change,
}: {
  id: string
  chosen: string[]
  change: (projects: string[]) => void
}) {
  const t = useText(discoveryText)
  const projects = usePages<DiscoveryProject>('/discovery/projects?limit=100')
  const others = projects.items.filter((p) => p.id !== id)
  if (projects.isError) return <Problem reason={projects.error} />
  if (!others.length && !projects.hasNextPage) return null
  return (
    <details className="svc-panel">
      <summary>{t('otherProjects')}</summary>
      <div className="svc-checks">
        {others.map((project) => (
          <CheckField
            key={project.id}
            label={project.key + ' · ' + project.name}
            checked={chosen.includes(project.id)}
            disabled={!chosen.includes(project.id) && chosen.length >= 99}
            onChange={(yes) =>
              change(yes ? [...chosen, project.id] : chosen.filter((key) => key !== project.id))
            }
          />
        ))}
      </div>
      <More list={projects} />
    </details>
  )
}

function Workspace({
  project,
  layout,
  config,
}: {
  project: ProjectDetail
  layout: DiscoveryLayout
  config: DiscoveryConfig
}) {
  const t = useText(discoveryText)
  const navigate = useNavigate()
  const { path } = useSite()
  const [params, setParams] = useSearchParams()
  const [settings, showSettings] = useState<DiscoveryConfig>()
  const [create, showCreate] = useState(false)
  const [text, search] = useState('')
  const q = useDebounced(text.trim())
  const stage = ideaStages.find((s) => s === params.get('stage')) ?? null
  const timeline = layout === 'TIMELINE'
  const ordering = timeline ? 'DATE' : (ideaOrders.find((s) => s === params.get('order')) ?? 'RICE')
  const type = timeline ? undefined : config.types.find((t) => t.id === params.get('type'))
  const others = [...new Set((params.get('projects') ?? '').split(',').filter((p) => p && p !== project.id))]
  const query = new URLSearchParams({ limit: '50' })
  if (timeline) query.set('projects', [project.id, ...others].join(','))
  else query.set('ordering', ordering)
  if (stage) query.set('stage', stage)
  if (type) query.set('type_id', type.id)
  if (q) query.set('q', q)
  const rows = usePages<Idea>(
    (timeline ? '/discovery/timeline' : ideasPath(project.id)) + '?' + query,
    true,
    () => 30000,
  )
  const item = params.get('idea')
  function change(key: string, value: string | null) {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    if (key !== 'idea') next.delete('shared')
    setParams(next)
  }
  function apply(view: DiscoveryView) {
    const filter = new URLSearchParams({ order: view.ordering, shared: view.id })
    if (view.stage) filter.set('stage', view.stage)
    search('')
    navigate(path(discoveryPath(project.key, view.layout) + '?' + filter))
  }
  function open(idea: Idea) {
    if (idea.project_id === project.id) change('idea', idea.id)
    else navigate(path(discoveryPath(idea.project_key) + '?idea=' + idea.id))
  }
  const icons = { LIST: List, MATRIX: Grid2X2, STAGES: Columns3, TIMELINE: GanttChart }
  function viewLink(key: DiscoveryLayout) {
    const next = new URLSearchParams(params)
    next.delete('idea')
    next.delete('shared')
    return path(discoveryPath(project.key, key) + (next.size ? '?' + next : ''))
  }
  return (
    <div className="page svc-base svc-stack idea-page">
      <Link className="idea-back" to={path('/p/' + project.key + '/summary')}>
        <ArrowLeft size={15} aria-hidden />
        {t('home')} · {project.name}
      </Link>
      <header className="svc-between">
        <div className="svc-actions">
          <ProjectMark project={project} size="large" />
          <h1>{t('ideas')}</h1>
        </div>
        <div className="svc-actions">
          {config.can_manage && (
            <button type="button" className="button" onClick={() => showSettings(config)}>
              <Settings2 size={16} aria-hidden />
              {t('settings')}
            </button>
          )}
          {config.can_create && (
            <button type="button" className="button primary" onClick={() => showCreate(true)}>
              <Plus size={16} aria-hidden />
              {t('new')}
            </button>
          )}
        </div>
      </header>
      <nav className="idea-navigation" aria-label={t('ideas')}>
        {layouts.map((key) => {
          const Icon = icons[key]
          return (
            <Link key={key} to={viewLink(key)} aria-current={layout === key ? 'page' : undefined}>
              <Icon size={16} aria-hidden />
              {t(key)}
            </Link>
          )
        })}
        <Link to={path(feedbackPath(project.key))}>
          <MessageSquareQuote size={16} aria-hidden />
          {t('feedback')}
        </Link>
      </nav>
      <IdeaViews
        project={project.id}
        apply={apply}
        selected={params.get('shared')}
        removed={(id) => {
          if (id === params.get('shared')) change('shared', null)
        }}
        current={{ name: '', ordering, stage, layout }}
        canEdit={config.can_edit}
      />
      <div className="idea-filters" role="group" aria-label={t('filter')}>
        <SearchBox label={t('search')} clear={t('clear')} value={text} onChange={search} />
        {!timeline && (
          <SelectField label={t('type')} value={type?.id ?? ''} onChange={(id) => change('type', id)}>
            <option value="">{t('allTypes')}</option>
            {config.types.map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))}
          </SelectField>
        )}
        <IdeaFilters
          stage={stage}
          ordering={ordering}
          setOrder={(value) => change('order', value)}
          setStage={(value) => change('stage', value)}
          timeline={timeline}
        />
      </div>
      {timeline && (
        <Projects id={project.id} chosen={others} change={(ids) => change('projects', ids.join(','))} />
      )}
      {rows.isError ? (
        <Problem reason={rows.error} retry={() => void rows.refetch()} />
      ) : rows.isPending ? (
        <Loading />
      ) : rows.items.length ? (
        <IdeaLayouts items={rows.items} open={open} layout={layout} />
      ) : q || type || stage ? (
        <Blank title={t('noMatch')} icon={Lightbulb}>
          <button
            type="button"
            className="button"
            onClick={() => {
              search('')
              setParams({})
            }}
          >
            {t('resetFilters')}
          </button>
        </Blank>
      ) : (
        <Blank title={t('empty')} icon={Lightbulb} hint={config.can_create ? t('emptyHint') : undefined} />
      )}
      <More list={rows} />
      {settings && config.can_manage && (
        <DiscoverySettings project={project} config={settings} close={() => showSettings(undefined)} />
      )}
      {create && config.can_create && (
        <IdeaEditor
          config={config}
          close={() => showCreate(false)}
          saved={(idea) => {
            showCreate(false)
            open(idea)
          }}
        />
      )}
      {item && (
        <IdeaDetail
          id={item}
          key={item}
          config={config}
          close={() => change('idea', null)}
          open={(id) => change('idea', id)}
        />
      )}
    </div>
  )
}

export default function Discovery() {
  const { key = '', view = 'list' } = useParams()
  const layout = layoutFromUrl(view)
  const { tenant } = useSite()
  const { project, reason, retry } = useProjectByKey(key)
  const t = useText(discoveryText)
  useTitle(project ? project.name + ' · ' + t('ideas') : t('ideas'))
  const enabled =
    !!project && project.kind === 'DISCOVERY' && !project.archived_at && canReadTeam(tenant.role)
  const config = useServiceQuery<DiscoveryConfig>(settingsPath(project?.id ?? ''), enabled)
  if (reason)
    return (
      <div className="page">
        <Problem reason={reason} retry={retry} />
      </div>
    )
  if ((!layout && view !== 'feedback') || (project && !enabled))
    return (
      <div className="page">
        <Problem reason={{ status: 404 }} />
      </div>
    )
  if (config.isError)
    return (
      <div className="page">
        <Problem reason={config.error} retry={() => void config.refetch()} />
      </div>
    )
  if (!project || !config.data)
    return (
      <div className="page">
        <Loading />
      </div>
    )
  if (!layout) return <Feedback key={project.id} project={project} config={config.data} />
  return <Workspace key={project.id} project={project} layout={layout} config={config.data} />
}
