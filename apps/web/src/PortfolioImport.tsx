import { FolderInput } from 'lucide-react'
import { useRef, useState } from 'react'
import type { WorkFile, WorkAnalysis } from '../../../packages/contracts/src/portfolio-work.js'
import type { PlanOptions } from '../../../packages/contracts/src/plans.js'
import { failure } from './identity'
import { useText } from './locale'
import { workText } from './portfolio-import-text'
import PortfolioMapping from './PortfolioMapping'
import { useOrganizationPermissions } from './project-context'
import { InputField, SelectField, useServiceQuery } from './service-common'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { useCommand } from './work-context'

function FileProblem({ reason }: { reason: unknown }) {
  const t = useText(workText)
  const { errors, status } = failure(reason)
  const issue = errors?.[0]
  const row = issue?.field.split('.')[1]
  const key =
    issue?.code === 'DUPLICATE_EXTERNAL_ID'
      ? 'duplicate'
      : issue?.code === 'TEAM_REQUIRED'
        ? 'teamMissing'
        : issue?.code === 'STATUS_REQUIRED'
          ? 'statusMissing'
          : issue?.code === 'BATCH_SIZE'
            ? 'limit'
            : row
              ? 'invalid'
              : 'format'
  if (status !== 422) return <Problem reason={reason} />
  return (
    <Problem reason={reason}>
      {row && (
        <>
          {t('row')} {row} ·{' '}
        </>
      )}
      {t(key)}
    </Problem>
  )
}
function Upload({ projects, close }: { projects: PlanOptions['projects']; close: () => void }) {
  const t = useText(workText)
  const [source, select] = useState<WorkFile['source']>('JIRA')
  const [project_id, pick] = useState(projects.length === 1 ? projects[0]!.id : '')
  const [origin, setOrigin] = useState('default')
  const [team, setTeam] = useState('')
  const [start, setStart] = useState('')
  const [points, setPoints] = useState('')
  const [file, setFile] = useState('')
  const [message, error] = useState<'encoding' | 'limit' | 'format'>()
  const [reading, read] = useState(false)
  const [analysis, show] = useState<WorkAnalysis>()
  const generation = useRef(0)
  const inspect = useCommand<WorkAnalysis>(show)
  const ready = !!(origin.trim() && projects.some((p) => p.id === project_id) && file && !reading)
  const input: WorkFile = {
    project_id,
    source,
    origin: origin.trim(),
    file,
    team_field: team.trim() || undefined,
    points_field: points.trim() || undefined,
    start_field: start.trim() || undefined,
  }
  async function load(raw?: File) {
    const id = ++generation.current
    error(undefined)
    setFile('')
    read(false)
    if (!raw) return
    if (raw.size > 524288) {
      error('limit')
      return
    }
    read(true)
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await raw.arrayBuffer())
      if (id !== generation.current) return
      if (text.trim()) setFile(text)
      else error('format')
    } catch {
      if (id === generation.current) error('encoding')
    } finally {
      if (id === generation.current) read(false)
    }
  }
  const jira = source === 'JIRA'
  return (
    <>
      <Dialog
        title={t('title')}
        onClose={close}
        busy={inspect.isPending}
        size="wide"
        className={analysis ? 'batch-obscured' : ''}
      >
        <form
          className="dialog-form svc-form"
          onKeyDown={requireConfirmation}
          onChange={() => inspect.reset()}
          onSubmit={(event) => {
            event.preventDefault()
            if (!ready || inspect.isPending) return
            inspect.mutate({ path: '/portfolio/imports/inspect', options: { method: 'POST', body: input } })
          }}
        >
          <p className="small muted">{t('lead')}</p>
          <fieldset className="svc-group" disabled={inspect.isPending}>
            <legend>{t('source')}</legend>
            <SelectField label={t('project')} value={project_id} onChange={pick} required>
              <option value="">{t('choose')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.key} · {p.name}
                </option>
              ))}
            </SelectField>
            <div className="svc-line pf-top">
              <SelectField
                label={t('source')}
                value={source}
                onChange={(v) => {
                  select(v === 'JIRA' ? 'JIRA' : 'AZURE_DEVOPS')
                  setTeam('')
                  setStart('')
                  setPoints('')
                }}
              >
                <option value="JIRA">Jira</option>
                <option value="AZURE_DEVOPS">Azure DevOps</option>
              </SelectField>
              <InputField label={t('origin')} value={origin} onChange={setOrigin} maxLength={128} required />
            </div>
            <p className="small muted">{t('originHint')}</p>
            <label className="field">
              {t('file')}
              <input
                type="file"
                aria-label={t('file')}
                accept=".json,application/json"
                className="control"
                required
                onChange={(e) => void load(e.target.files?.[0])}
              />
              <span className="field-hint">{t('limit')}</span>
            </label>
            <span className="small">{t(jira ? 'jiraHint' : 'azureHint')}</span>
            {message && (
              <p role="alert" className="note error">
                {t(message)}
              </p>
            )}
            <details className="svc-panel">
              <summary>{t('custom')}</summary>
              <div className="svc-stack">
                <small className="muted">{t('customHint')}</small>
                <InputField
                  label={t('teamField')}
                  value={team}
                  onChange={setTeam}
                  placeholder={jira ? 'team' : 'System.AreaPath'}
                  maxLength={255}
                />
                <InputField
                  label={t('pointsField')}
                  value={points}
                  onChange={setPoints}
                  placeholder={jira ? 'storyPoints' : 'Microsoft.VSTS.Scheduling.StoryPoints'}
                  maxLength={255}
                />
                <InputField
                  label={t('startField')}
                  value={start}
                  onChange={setStart}
                  placeholder={jira ? 'startdate' : 'Microsoft.VSTS.Scheduling.StartDate'}
                  maxLength={255}
                />
              </div>
            </details>
          </fieldset>
          {inspect.isError && <FileProblem reason={inspect.error} />}
          <div className="dialog-actions">
            <Cancel onClick={close} disabled={inspect.isPending} />
            <Submit busy={inspect.isPending || reading} disabled={!ready}>
              {t('read')}
            </Submit>
          </div>
        </form>
      </Dialog>
      {analysis && (
        <PortfolioMapping input={input} info={analysis} close={close} back={() => show(undefined)} />
      )}
    </>
  )
}
export default function PortfolioImport() {
  const t = useText(workText)
  const [open, show] = useState(false)
  const permissions = useOrganizationPermissions()
  const allowed = permissions.isSuccess && permissions.data.permissions.includes('bulk.use')
  const options = useServiceQuery<PlanOptions>('/plans/options', allowed)
  const projects = options.isSuccess ? options.data.projects.filter((p) => p.can_manage) : []
  if (!allowed || !projects.length) return null
  return (
    <>
      <button type="button" className="button compact" onClick={() => show(true)}>
        <FolderInput size={15} aria-hidden />
        {t('open')}
      </button>
      {open && <Upload projects={projects} close={() => show(false)} />}
    </>
  )
}
