import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { WandSparkles } from 'lucide-react'
import { aiEditorTasks } from '../../../packages/contracts/src/ai-options.js'
import type { AiOptions } from '../../../packages/contracts/src/ai-settings.js'
import type { AiRequest, AiReceipt } from '../../../packages/contracts/src/ai-model.js'
import { useText } from './locale'
import { useSite, useCommand, useInvalidate } from './work-context'
import { useServiceQuery, SelectField } from './service-common'
import { Dialog, Problem } from './ui'
import AiCurrent from './AiReview'
import { aiOptions, aiSessions, selectedText, replaceSelection, type TextRange } from './ai-model'
import { aiText } from './ai-text'
import { canReadTeam } from './organization'
import './styles/service.css'
import './styles/ai.css'

type EditorInput = Extract<AiRequest, { mode: 'EDITOR' }>
type Fragment = { value: string; range: TextRange }
type SelectionProps = {
  projectId: string
  source?: EditorInput['targets']['source']
  field: EditorInput['field']
  draft: Fragment
  onUse: (result: string) => void
  onCancel: () => void
}

function Selection({ projectId, source, field, draft, onUse, onCancel }: SelectionProps) {
  const t = useText(aiText)
  const [id, setId] = useState('')
  const [operation, choose] = useState<EditorInput['operation']>('REWRITE')
  const [instruction, write] = useState('')
  const refresh = useInvalidate()
  const start = useCommand<AiReceipt>(async (result) => {
    setId(result.id)
    await refresh(aiSessions)
  })
  const fragment = selectedText(draft.value, draft.range)
  function generate() {
    const body: EditorInput = {
      mode: 'EDITOR',
      targets: { project_id: projectId, ...(source && { source }) },
      field,
      operation,
      fragment,
      instruction: instruction.trim() || t(operation),
    }
    if (!start.isPending && fragment.trim())
      start.mutate({ path: aiSessions, options: { method: 'POST', body } })
  }
  if (!fragment.trim()) return <p className="note">{t('chooseFragment')}</p>
  if (id) return <AiCurrent id={id} onInsert={onUse} onCancel={onCancel} />
  return (
    <>
      <div>
        <strong className="small">{t('fragment')}</strong>
        <div className="ai-body ai-fragment">{fragment}</div>
      </div>
      <SelectField
        label={t('operation')}
        value={operation}
        onChange={(v) => choose(v as EditorInput['operation'])}
      >
        {aiEditorTasks.map((task) => (
          <option key={task} value={task}>
            {t(task)}
          </option>
        ))}
      </SelectField>
      <label className="field">
        {t('instruction')}
        <textarea
          className="control"
          value={instruction}
          rows={2}
          maxLength={12000}
          placeholder={t(operation)}
          onChange={(e) => write(e.target.value)}
        />
      </label>
      <p className="muted small">{t('sensitive')}</p>
      {start.isError && <Problem reason={start.error} />}
      <button
        type="button"
        className="button primary"
        disabled={start.isPending || fragment.length > 20000}
        onClick={generate}
      >
        {t('preview')}
      </button>
    </>
  )
}

export function ScratchEditor({ projectId, field }: { projectId: string; field: EditorInput['field'] }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const t = useText(aiText)
  const { notify } = useSite()
  const [text, write] = useState('')
  const [range, select] = useState<TextRange>({ start: 0, end: 0 })
  const [pending, lock] = useState<Fragment>()
  const segment = selectedText(text, range)
  function apply(value: string) {
    if (pending && pending.value === text) {
      write(replaceSelection(text, pending.range, value))
      select({ start: 0, end: 0 })
      notify(t('inserted'))
    }
    lock(undefined)
  }
  return (
    <>
      <label className="field">
        {t('draft')}
        <textarea
          ref={ref}
          className="control"
          value={text}
          rows={7}
          readOnly={!!pending}
          maxLength={100000}
          placeholder={t('chooseFragment')}
          onChange={(e) => {
            write(e.target.value)
            select({ start: 0, end: 0 })
          }}
          onSelect={(e) =>
            select({ start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd })
          }
        />
      </label>
      {!pending ? (
        <div className="svc-actions">
          <button
            type="button"
            className="button"
            disabled={!text.trim()}
            onClick={() => {
              ref.current?.focus()
              ref.current?.select()
              select({ start: 0, end: text.length })
            }}
          >
            {t('useAll')}
          </button>
          <button
            type="button"
            className="button primary"
            onClick={() => lock({ range, value: text })}
            disabled={!segment.trim()}
          >
            {t('edit')}
          </button>
        </div>
      ) : (
        <>
          <Selection
            projectId={projectId}
            draft={pending}
            field={field}
            onCancel={() => lock(undefined)}
            onUse={apply}
          />
          <button className="button compact" type="button" onClick={() => lock(undefined)}>
            {t('back')}
          </button>
        </>
      )}
    </>
  )
}

type EntryProps = {
  projectId: string
  restricted: boolean
  source?: SelectionProps['source']
  value: string
  range: () => TextRange
  change: (text: string) => void
}
export default function EditorEntry({ projectId, restricted, source, value, range, change }: EntryProps) {
  const { tenant, notify } = useSite()
  const t = useText(aiText)
  const result = useServiceQuery<AiOptions>(aiOptions, canReadTeam(tenant.role))
  const options = result.data
  const project = options?.projects.find((p) => p.id === projectId)
  const [pending, show] = useState<Fragment>()
  if (
    !result.isSuccess ||
    !options?.available ||
    !options.field_types.includes('DESCRIPTION') ||
    !project ||
    (restricted && !project.can_share_restricted)
  )
    return null
  function apply(text: string) {
    if (pending?.value === value) {
      change(replaceSelection(value, pending.range, text))
      notify(t('inserted'))
    }
    show(undefined)
  }
  return (
    <>
      <button
        type="button"
        className="icon-button"
        aria-label={t('edit')}
        title={t('edit')}
        onClick={() => show({ value, range: range() })}
      >
        <WandSparkles size={15} aria-hidden />
      </button>
      {pending &&
        createPortal(
          <Dialog title={t('edit')} onClose={() => show(undefined)} size="wide">
            <div className="dialog-body svc-form svc-stack ai-page" onKeyDown={(e) => e.stopPropagation()}>
              <span className="small muted">
                {project.key} · {options.model}
              </span>
              {pending.value !== value ? (
                <p className="note warning">{t('originalChanged')}</p>
              ) : (
                <Selection
                  projectId={projectId}
                  draft={pending}
                  field="DESCRIPTION"
                  source={source}
                  onCancel={() => show(undefined)}
                  onUse={apply}
                />
              )}
            </div>
          </Dialog>,
          document.body,
        )}
    </>
  )
}
