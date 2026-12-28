import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowRight,
  FileText,
  NotebookPen,
  SearchCheck,
  ShieldCheck,
  Workflow,
  WandSparkles,
} from 'lucide-react'
import { aiModes, type AiCommand, type AiMode } from '../../../packages/contracts/src/ai-options.js'
import type { AiOptions } from '../../../packages/contracts/src/ai-settings.js'
import type { AiReceipt, AiRequest } from '../../../packages/contracts/src/ai-model.js'
import { useCommand, useInvalidate, useSite } from './work-context'
import { CheckField, NumberField, SelectField, toggled } from './service-common'
import { Problem, Submit } from './ui'
import { useText } from './locale'
import { aiText } from './ai-text'
import { aiSessions, aiPage, canUse, aiLabels, aiModeLabels, type AiProject } from './ai-model'
import { ScratchEditor } from './AiEditor'
import { SourceChoice, TypeChoice, type PickedIssue } from './AiSources'

const icons = {
  NOTES: NotebookPen,
  SEARCH: SearchCheck,
  EDITOR: WandSparkles,
  SUMMARY: FileText,
  AGENT: Workflow,
}

function Request({
  project,
  mode,
  max,
}: {
  project: AiProject
  mode: Exclude<AiMode, 'EDITOR'>
  max: number
}) {
  const t = useText(aiText)
  const { path } = useSite()
  const navigate = useNavigate()
  const refresh = useInvalidate()
  const [text, write] = useState('')
  const [typeIds, types] = useState<string[]>([])
  const [issues, pick] = useState<PickedIssue[]>([])
  const [commands, allow] = useState<AiCommand[]>([])
  const [budget, limit] = useState(Math.min(5, max))
  const start = useCommand<AiReceipt>(async (response) => {
    navigate(path(aiPage(response.id)))
    await refresh(aiSessions)
  })
  const instruction = text.trim()
  const project_id = project.id
  const targets = { project_id, issue_ids: issues.map((issue) => issue.id) }
  const scoped = mode === 'SUMMARY' || mode === 'AGENT'
  const valid =
    !!instruction &&
    (!scoped || issues.length > 0) &&
    (mode !== 'AGENT' || (commands.length > 0 && (!commands.includes('LINK') || issues.length >= 2)))
  const caption =
    mode === 'NOTES' ? 'notes' : mode === 'SEARCH' ? 'question' : mode === 'AGENT' ? 'goal' : 'instruction'
  function send() {
    if (!valid || start.isPending) return
    const body: AiRequest =
      mode === 'NOTES'
        ? { mode, instruction, targets: { project_id, ...(typeIds.length && { type_ids: typeIds }) } }
        : mode === 'SEARCH'
          ? { mode, instruction, targets: { project_id } }
          : mode === 'SUMMARY'
            ? { mode, instruction, targets }
            : { mode, instruction, targets, commands, budget }
    start.mutate({ path: aiSessions, options: { method: 'POST', body } })
  }
  return (
    <form
      className="svc-stack"
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      <label className="field">
        {t(caption)}
        <textarea
          required
          className="control"
          autoComplete="off"
          rows={mode === 'NOTES' ? 7 : 3}
          maxLength={12000}
          value={text}
          placeholder={t('instructionsHint')}
          onChange={(e) => write(e.target.value)}
        />
      </label>
      {mode === 'NOTES' && <TypeChoice project={project} ids={typeIds} onChange={types} />}
      {scoped && <SourceChoice project={project} selected={issues} onChange={pick} />}
      {mode === 'AGENT' && (
        <fieldset className="svc-group">
          <legend>{t('actions')}</legend>
          <div className="svc-checks">
            {project.commands.map((command) => (
              <CheckField
                key={command}
                label={t(command)}
                checked={commands.includes(command)}
                onChange={() => allow(toggled(commands, command))}
              />
            ))}
          </div>
          <NumberField label={t('budget')} min={1} max={max} value={budget} onChange={limit} />
        </fieldset>
      )}
      <p className="small muted">{t('sensitive')}</p>
      {start.isError && <Problem reason={start.error} retry={() => void refresh('/ai/options')} />}
      <div className="svc-actions">
        <Submit busy={start.isPending} icon={ArrowRight} disabled={!valid}>
          {t('preview')}
        </Submit>
        <span className="small muted">{t('noChange')}</span>
      </div>
    </form>
  )
}

function Modes({ project, options }: { project: AiProject; options: AiOptions }) {
  const t = useText(aiText)
  const modes = aiModes.filter((m) => canUse(m, options.field_types, project))
  const [choice, select] = useState<AiMode>()
  const mode = choice && modes.includes(choice) ? choice : modes[0]
  if (!mode) return <p className="note">{t('unavailable')}</p>
  return (
    <>
      <div className="ai-modes" role="group" aria-label={t('mode')}>
        {modes.map((k) => {
          const Icon = icons[k]
          return (
            <button type="button" key={k} aria-pressed={k === mode} onClick={() => select(k)}>
              <Icon size={19} aria-hidden />
              <span>{t(k)}</span>
            </button>
          )
        })}
      </div>
      <p className="small muted">{t(aiModeLabels[mode])}</p>
      {mode === 'EDITOR' ? (
        <ScratchEditor
          projectId={project.id}
          field={options.field_types.includes('DESCRIPTION') ? 'DESCRIPTION' : 'SUMMARY'}
        />
      ) : (
        <Request key={mode} mode={mode} project={project} max={options.max_actions ?? 1} />
      )}
    </>
  )
}

export default function AiPrompt({ options }: { options: AiOptions }) {
  const t = useText(aiText)
  const [id, choose] = useState('')
  const project = options.projects.find((p) => p.id === id) ?? options.projects[0]
  if (!project) return null
  return (
    <section className="svc-panel svc-stack ai-prompt">
      <div className="svc-between">
        <h2>{t('new')}</h2>
        <span className="ai-badge">
          <ShieldCheck size={15} aria-hidden />
          {options.model}
        </span>
      </div>
      <SelectField label={t('project')} value={project.id} onChange={choose}>
        {options.projects.map((p) => (
          <option value={p.id} key={p.id}>
            {p.key} · {p.name}
          </option>
        ))}
      </SelectField>
      <details className="small">
        <summary>{t('sent')}</summary>
        <div className="svc-actions ai-fields">
          {options.field_types
            .filter((f) => f !== 'KNOWLEDGE')
            .map((k) => (
              <span key={k}>{t(aiLabels[k])}</span>
            ))}
        </div>
      </details>
      <Modes key={project.id} options={options} project={project} />
    </section>
  )
}
