import { useState, useRef, useLayoutEffect } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, Check, GitBranch, GitPullRequest, RotateCcw, Save, Trash2 } from 'lucide-react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type {
  SchemeView,
  Validation,
  WorkflowDraft,
  CreateDraft,
} from '../../../packages/contracts/src/workflows.js'
import type { Accepted } from '../../../packages/contracts/src/jobs.js'
import { templates } from '../../../packages/contracts/src/templates.js'
import { useSite, useCommand, useInvalidate } from './work-context'
import { failure } from './identity'
import { Dialog, Problem, Cancel } from './ui'
import { Loading } from './frame'
import { useCatalogLabel } from './project-context'
import { useText } from './locale'
import { projectText } from './project-text'
import { workflowText } from './workflow-text'
import WorkflowApprovals from './WorkflowApprovals'
import { WorkflowStates, TransitionList, Review } from './WorkflowStates'
import { ArcEditor } from './WorkflowRules'
import { changeArc, type Changes } from './workflow-graph'
import './styles/workflow.css'

type ProjectProps = { project: ProjectDetail }
type EditorProps = ProjectProps & { view: SchemeView; close: () => void }
type Page = 'states' | 'arcs' | 'approvals' | 'validation'
type Confirmation = 'exit' | 'publish' | 'discard'
const source = (value: string): CreateDraft => {
  const [kind, code] = value.split(':')
  if (kind === 'revision') return { revision: Number(code) }
  const template = templates.find((v) => v === code)
  return template ? { template } : {}
}
const content = ({ graph, replacements }: Changes) => ({ graph, replacements })
function Impact({ view }: { view: SchemeView }) {
  const t = useText(workflowText),
    label = useCatalogLabel()
  return (
    <section className="wf-impact">
      <h3>
        {t('projects')} <span className="badge">{view.projects.length}</span>
      </h3>
      {view.projects.map((p) => (
        <div className="wf-target" key={p.id}>
          <strong>
            {p.key} · {p.name}
          </strong>
          <span>{p.types.map(label).join(' · ')}</span>
        </div>
      ))}
      {view.management_mode === 'COMPANY' && (
        <p className="small muted">{t(view.local_only ? 'localHint' : 'sharedHint')}</p>
      )}
    </section>
  )
}

function DraftPicker({
  view,
  create,
  resume,
}: {
  view: SchemeView
  create: (body: CreateDraft) => void
  resume: (id: string) => void
}) {
  const t = useText(workflowText)
  const tr = useText(projectText)
  const [base, select] = useState('revision:' + view.revision)
  return (
    <div className="wf-block">
      {view.drafts.length > 0 && (
        <section className="wf-drafts">
          <h3>{t('drafts')}</h3>
          {view.drafts.map((d, i) => (
            <div className="wf-line" key={d.id}>
              <div>
                <strong>
                  {t('draft')} {view.drafts.length - i}
                </strong>{' '}
                · {t('revision')} {d.base_revision} · v{d.version}
              </div>
              <button type="button" className="button compact" onClick={() => resume(d.id)}>
                {t('resume')} <ArrowRight size={14} aria-hidden />
              </button>
            </div>
          ))}
        </section>
      )}
      <div className="wf-line">
        <label className="field">
          {t('source')}
          <select className="control" value={base} onChange={(e) => select(e.target.value)}>
            <optgroup label={t('revisions')}>
              {view.revisions.map((r) => (
                <option key={r} value={'revision:' + r}>
                  {t('revision')} {r}
                </option>
              ))}
            </optgroup>
            <optgroup label={t('templates')}>
              {templates.map((template) => (
                <option key={template} value={'template:' + template}>
                  {tr(template)}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <button className="button primary" type="button" onClick={() => create(source(base))}>
          <GitBranch size={16} aria-hidden />
          {t('create')}
        </button>
      </div>
    </div>
  )
}

function Confirm({
  mode,
  view,
  busy,
  cancel,
  proceed,
}: {
  mode: Confirmation
  view: SchemeView
  busy: boolean
  cancel: () => void
  proceed: (background: boolean) => void
}) {
  const t = useText(workflowText)
  const [background, setBackground] = useState(false)
  return (
    <Dialog title={t(`${mode}Question`)} onClose={cancel} busy={busy}>
      <div className="form-stack">
        <p>{t(`${mode}Info`)}</p>
        {mode === 'publish' && (
          <>
            <Impact view={view} />
            <label className="check">
              <input type="checkbox" checked={background} onChange={(e) => setBackground(e.target.checked)} />
              {t('background')}
            </label>
          </>
        )}
        <div className="dialog-actions">
          <Cancel onClick={cancel} disabled={busy} />
          <button
            disabled={busy}
            type="button"
            onClick={() => proceed(background)}
            className={'button ' + (mode === 'publish' ? 'primary' : 'danger')}
          >
            {t(`${mode}Yes`)}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

function Designer({ project, view, close }: EditorProps) {
  const t = useText(workflowText)
  const { api, path, notify } = useSite()
  const navigate = useNavigate()
  const invalidate = useInvalidate()
  const [draft, setDraft] = useState<WorkflowDraft>()
  const [edits, setEdits] = useState<Changes[]>([])
  const [tab, select] = useState<Page>('states')
  const [arc, editArc] = useState<number>()
  const [confirm, ask] = useState<Confirmation>()
  const [report, setReport] = useState<Validation>()
  const [comparison, compare] = useState<WorkflowDraft>()
  const [conflict, setConflict] = useState(false)
  const top = useRef<HTMLDivElement>(null)
  const current = edits.at(-1) ?? (draft ? content(draft) : { graph: view.graph, replacements: [] })
  const dirty = !!edits.length
  const obsolete = draft && draft.base_revision !== view.revision
  const root = '/drafts/' + draft?.id
  const save = useCommand<WorkflowDraft>(() => {})
  const publication = useCommand<SchemeView | Accepted>(() => {})
  const operation = useMutation({
    mutationFn: async (run: () => Promise<void>) => run(),
    onError: (err) => {
      ask(undefined)
      if (failure(err).status === 412) setConflict(true)
    },
    gcTime: 0,
  })
  const busy = operation.isPending
  const execute = operation.mutate
  useLayoutEffect(() => {
    const node = top.current
    if (!node) return
    const parent = node.closest('dialog')
    if (parent) parent.scrollTop = 0
    node.focus({ preventScroll: true })
  }, [arc, tab, draft?.id])
  function load(d: WorkflowDraft) {
    if (d.state !== 'DRAFT') throw { status: 409, code: 'CONFLICT' }
    setDraft(d)
    setEdits([])
    setReport(undefined)
    compare(undefined)
    setConflict(false)
    select('states')
  }
  const create = (body: CreateDraft) =>
    execute(async () => {
      const d = await save.mutateAsync({
        path: '/schemes/' + view.id + '/drafts',
        options: { method: 'POST', body: { ...body, ...(view.local_only && { project_id: project.id }) } },
      })
      load(d)
    })
  const resume = (id: string) => execute(async () => load(await api.request<WorkflowDraft>('/drafts/' + id)))
  const change = (next: Changes) => {
    setEdits((list) => [...list.slice(-29), next])
    setReport(undefined)
    operation.reset()
  }
  const separate = () =>
    execute(async () => {
      const copy = await save.mutateAsync({
        path: '/schemes/' + view.id + '/drafts',
        options: {
          method: 'POST',
          body: { revision: view.revision, ...(view.local_only && { project_id: project.id }) },
        },
      })
      // If the write fails the editor still points at the new draft and retains
      // the local changes. A retry cannot overwrite the other version.
      setDraft(copy)
      setEdits([current])
      setReport(undefined)
      compare(undefined)
      setConflict(false)
      const saved = await save.mutateAsync({
        path: '/drafts/' + copy.id,
        options: { method: 'PATCH', version: copy.version, body: content(current) },
      })
      load(saved)
    })
  const persist = async () => {
    if (!draft || !dirty) return draft!
    const saved = await save.mutateAsync({
      path: root,
      options: { method: 'PATCH', version: draft.version, body: content(current) },
    })
    setDraft(saved)
    setEdits([])
    return saved
  }
  const validate = () =>
    execute(async () => {
      const saved = await persist()
      const result = await api.request<Validation>(root + '/validate', { method: 'POST', body: {} })
      if (result.version !== saved.version) throw { status: 412, code: 'STALE_VERSION' }
      setReport(result)
      select('validation')
    })
  const done = (background: boolean) => {
    if (confirm === 'exit') {
      close()
      return
    }
    execute(async () => {
      if (confirm === 'discard') {
        await save.mutateAsync({
          path: root + '/discard',
          options: { method: 'POST', version: draft!.version, body: {} },
        })
        close()
        return
      }
      const result = await publication.mutateAsync({
        path: root + '/publish',
        options: { method: 'POST', version: draft!.version, body: { background } },
      })
      close()
      if ('job_id' in result) {
        notify(t('queued'))
        navigate(path('/admin/jobs?job=' + result.job_id))
      } else notify(t('published'))
      await invalidate('/jobs', '/schemes/', '/drafts/', '/projects', '/boards/', '/issues/', '/search')
    })
  }
  const requestClose = () => {
    if (dirty || arc !== undefined) ask('exit')
    else close()
  }
  const props = { view, data: current, change: draft && !obsolete ? change : undefined }
  const tabs: Page[] = draft
    ? ['states', 'arcs', 'approvals', 'validation']
    : current.graph.states.some((s) => s.approval)
      ? ['states', 'arcs', 'approvals']
      : ['states', 'arcs']
  const missingVoters = current.graph.states.some((s) => s.approval && !s.approval.voters.length)
  return (
    <Dialog title={t('title')} size="full" busy={busy} onClose={requestClose} className="wf-dialog">
      <div ref={top} tabIndex={-1} className="wf-focus" />
      <fieldset disabled={busy} className="wf-editor">
        {arc !== undefined ? (
          <ArcEditor
            {...props}
            project={project}
            index={arc}
            close={() => editArc(undefined)}
            apply={(next) => {
              change(changeArc(current, arc, next))
              editArc(undefined)
            }}
          />
        ) : (
          <>
            <div className="wf-line">
              <div className="wf-title">
                <GitPullRequest size={18} aria-hidden />
                <strong>{view.name}</strong>
                <span className="badge">
                  {t('revision')} {view.revision}
                </span>
                {view.management_mode === 'COMPANY' && (
                  <span className="badge">{t(view.local_only ? 'local' : 'shared')}</span>
                )}
              </div>
              {draft && (
                <div className="wf-controls">
                  <span role="status" className="wf-small">
                    {t('draft')} · v{draft.version} · {t(dirty ? 'dirty' : 'saved')}
                  </span>
                  {dirty && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={t('undo')}
                      title={t('undo')}
                      onClick={() => {
                        setEdits((list) => list.slice(0, -1))
                        setReport(undefined)
                      }}
                    >
                      <RotateCcw size={16} aria-hidden />
                    </button>
                  )}
                </div>
              )}
            </div>
            <Impact view={view} />
            {!draft && <DraftPicker view={view} create={create} resume={resume} />}
            {obsolete && (
              <p role="alert" className="wf-warning">
                {t('obsolete')}
              </p>
            )}
            <nav className="wf-tabs" aria-label={t('title')}>
              {tabs.map((key) => (
                <button type="button" key={key} aria-pressed={tab === key} onClick={() => select(key)}>
                  {t(key)}
                </button>
              ))}
            </nav>
            {tab === 'states' ? (
              <WorkflowStates {...props} />
            ) : tab === 'arcs' ? (
              <TransitionList
                {...props}
                edit={props.change ? editArc : undefined}
                remove={(i) => change(changeArc(current, i))}
              />
            ) : tab === 'approvals' ? (
              <WorkflowApprovals {...props} project={project} />
            ) : (
              <Review {...props} project={project} report={report} />
            )}
            {conflict ? (
              <div className="wf-warning" role="alert">
                <p>{t('stale')}</p>
                {!comparison ? (
                  <button
                    className="button compact"
                    type="button"
                    onClick={() => execute(async () => compare(await api.request<WorkflowDraft>(root)))}
                  >
                    {t('compare')}
                  </button>
                ) : (
                  <div className="wf-block">
                    <h3>
                      {t('saved')} · v{comparison.version}
                    </h3>
                    <WorkflowStates view={view} data={comparison} />
                    <TransitionList view={view} data={comparison} />
                    <div className="wf-controls">
                      <button type="button" className="button primary compact" onClick={separate}>
                        {t('keepSeparate')}
                      </button>
                      <button
                        type="button"
                        disabled={comparison.state !== 'DRAFT'}
                        className="button compact"
                        onClick={() => load(comparison)}
                      >
                        {t('restoreDraft')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              operation.error && <Problem reason={operation.error} />
            )}
            {draft && (
              <footer className="wf-footer">
                <button
                  type="button"
                  className="button plain wf-discard"
                  aria-label={t('discard')}
                  onClick={() => ask('discard')}
                  disabled={conflict}
                >
                  <Trash2 size={16} aria-hidden />
                  <span>{t('discard')}</span>
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={validate}
                  disabled={!!obsolete || conflict || missingVoters}
                >
                  <Save size={16} aria-hidden />
                  {t('check')}
                </button>
                <button
                  type="button"
                  className="button primary"
                  disabled={!!obsolete || conflict || !report?.valid || dirty}
                  onClick={() => ask('publish')}
                >
                  <Check size={16} aria-hidden />
                  {t('publish')}
                </button>
              </footer>
            )}
          </>
        )}
      </fieldset>
      {confirm && (
        <Confirm mode={confirm} view={view} cancel={() => ask(undefined)} proceed={done} busy={busy} />
      )}
    </Dialog>
  )
}

function WorkflowLoader({ project, local, close }: ProjectProps & { local: boolean; close: () => void }) {
  const { api, key } = useSite()
  const t = useText(workflowText)
  const endpoint = '/schemes/' + project.scheme_id + (local ? '?project_id=' + project.id : '')
  const scheme = useQuery({
    queryKey: [...key, endpoint],
    queryFn: ({ signal }) => api.request<SchemeView>(endpoint, { signal }),
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  if (!scheme.data)
    return (
      <Dialog title={t('title')} onClose={close}>
        {scheme.error ? <Problem reason={scheme.error} retry={() => void scheme.refetch()} /> : <Loading />}
      </Dialog>
    )
  return <Designer view={scheme.data} project={project} close={close} />
}

export default function WorkflowEditor({ project }: ProjectProps) {
  const t = useText(workflowText)
  const { tenant } = useSite()
  const [open, show] = useState(false)
  const shared = project.management_mode === 'COMPANY'
  const [local, setLocal] = useState(shared)
  return (
    <section className="project-section wf-settings">
      <header>
        <h2>
          {t('title')}{' '}
          <span className="badge">
            {t('revision')} {project.scheme_revision}
          </span>
        </h2>
        <button className="button compact" type="button" onClick={() => show(true)}>
          <GitBranch size={15} aria-hidden />
          {t('configure')}
        </button>
      </header>
      <p className="small muted">{t('hint')}</p>
      {shared && (tenant.role === 'admin' || tenant.role === 'owner') && (
        <div className="wf-controls">
          {[true, false].map((value) => (
            <label key={String(value)} className="check">
              <input type="radio" name="copy" checked={value === local} onChange={() => setLocal(value)} />
              {t(value ? 'local' : 'shared')}
            </label>
          ))}
        </div>
      )}
      {open && <WorkflowLoader project={project} local={local} close={() => show(false)} />}
    </section>
  )
}
