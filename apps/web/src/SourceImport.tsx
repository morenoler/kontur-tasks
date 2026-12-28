import {ordinaryType} from '../../../packages/contracts/src/ops-options.js'
import { useState, useRef, useEffect } from 'react'
import { FolderInput, SearchCheck } from 'lucide-react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { BatchPage } from '../../../packages/contracts/src/batches.js'
import type {
  ImportedFile,
  SourceKind,
  SourceReport as Report,
} from '../../../packages/contracts/src/source-import.js'
import { BatchReview } from './BatchReview'
import { sourceNames, applyMapping, addUnknown, type MappingRow } from './exchange'
import { exchangeText } from './exchange-text'
import { failure } from './identity'
import { useText } from './locale'
import { useCatalogLabel } from './project-context'
import { SourceReport } from './SourceReport'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { useCommand } from './work-context'

function ImportForm({ project, close }: { project: ProjectDetail; close: () => void }) {
  const t = useText(exchangeText)
  const label = useCatalogLabel()
  const [source, choose] = useState<SourceKind>('JIRA')
  const [text, setText] = useState('')
  const [reading, read] = useState(false)
  const [error, setError] = useState<'encoding' | 'tooLarge' | 'INVALID_FILE'>()
  const generation = useRef(0)
  const focus = useRef<HTMLHeadingElement>(null)
  const [report, setReport] = useState<Report>()
  const [rows, setRows] = useState<MappingRow[]>([])
  const [review, setReview] = useState<BatchPage>()
  const preview = useCommand<BatchPage>((result) => {
    const current = result.source_report
    if (!current?.unmapped_values.length) {
      setReview(result)
      return
    }
    // A source can have more values than a single report page. Keep every accepted mapping.
    setRows((prev) => addUnknown(prev, current.unmapped_values))
    setReport(current)
  })
  useEffect(() => {
    if (report) focus.current?.focus()
  }, [report])
  const options = {
    type: project.types.filter((r) => ordinaryType(r) && (r.level === 0 || r.level === -1)),
    status: project.statuses,
    assignee: project.members,
  }
  const parents = options.type.filter((r) => r.level === 0)
  const children = options.type.filter((r) => r.level === -1)
  const names: Record<string, string> = {}
  for (const r of [...project.priorities, ...project.types, ...project.statuses]) names[r.id] = label(r)
  for (const r of project.members) names[r.id] = r.name
  const mapping = applyMapping(rows)
  const unavailable = !text || reading || !parents.length || (!!rows.length && !mapping)
  const detail = preview.isError ? failure(preview.error).errors?.[0] : undefined
  const known = detail && Object.hasOwn(exchangeText, detail.code)
  const line = detail?.field.split('.')[1]
  function reset() {
    setReport(undefined)
    setRows([])
    preview.reset()
  }
  async function load(file?: File) {
    const request = ++generation.current
    reset()
    setText('')
    setError(undefined)
    read(false)
    if (!file) return
    if (file.size > 524288) {
      setError('tooLarge')
      return
    }
    read(true)
    try {
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (request !== generation.current) return
      if (!raw.trim()) setError('INVALID_FILE')
      else setText(raw)
    } catch {
      if (request === generation.current) setError('encoding')
    } finally {
      if (request === generation.current) read(false)
    }
  }
  return (
    <>
      <Dialog
        title={t('title')}
        size="wide"
        onClose={close}
        busy={preview.isPending}
        className={review ? 'batch-obscured' : ''}
      >
        <form
          className="dialog-form"
          onKeyDown={requireConfirmation}
          onChange={() => preview.reset()}
          onSubmit={(e) => {
            e.preventDefault()
            if (unavailable || preview.isPending) return
            const data = new FormData(e.currentTarget)
            const body: ImportedFile = {
              source,
              project_id: project.id,
              origin: String(data.get('origin') ?? '').trim() || undefined,
              file: text,
              default_type_id: String(data.get('parent') ?? ''),
              subtask_type_id: String(data.get('child') ?? '') || undefined,
              mapping,
            }
            preview.mutate({ path: '/imports/preview', options: { method: 'POST', body } })
          }}
        >
          <fieldset className="batch-arc" disabled={preview.isPending}>
            <legend>
              {project.key} · {project.name}
            </legend>
            <div className="csv-choices">
              <label className="field">
                {t('source')}
                <select
                  data-focus
                  className="control"
                  value={source}
                  onChange={(e) => {
                    reset()
                    choose(e.target.value as SourceKind)
                  }}
                >
                  {Object.entries(sourceNames).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                {t('origin')}
                <input
                  name="origin"
                  className="control"
                  maxLength={128}
                  placeholder="default"
                  aria-describedby="source-name-hint"
                  onChange={() => setReport(undefined)}
                />
              </label>
            </div>
            <div id="source-name-hint" className="small muted">
              {t('originHint')}
            </div>
            <label className="field">
              {t('file')}
              <input
                className="control"
                type="file"
                required
                accept=".csv,.json,text/csv,application/json"
                aria-describedby="source-file-hint"
                onChange={(e) => void load(e.target.files?.[0])}
              />
            </label>
            <div id="source-file-hint" className="small muted">
              {t('help')}
            </div>
            <div className="csv-choices">
              <label className="field">
                {t('fallback')}
                <select
                  name="parent"
                  className="control"
                  required
                  defaultValue={parents.find((r) => r.code === 'TASK')?.id ?? parents[0]?.id}
                >
                  {parents.map((r) => (
                    <option value={r.id} key={r.id}>
                      {names[r.id]}
                    </option>
                  ))}
                </select>
              </label>
              {!!children.length && (
                <label className="field">
                  {t('child')}
                  <select name="child" className="control">
                    {children.map((r) => (
                      <option value={r.id} key={r.id}>
                        {names[r.id]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </fieldset>
          {report && <SourceReport report={report} />}
          {!!rows.length && (
            <fieldset className="batch-arc" disabled={preview.isPending}>
              <h3 ref={focus} tabIndex={-1}>
                {t('map')}
              </h3>
              <div className="small muted">{t('mapHint')}</div>
              <div className="source-rows">
                {rows.map(({ field, value, selected }, index) => (
                  <label className="field" key={field + '|' + value}>
                    <span>
                      {t(field)} · {value}
                    </span>
                    <select
                      required
                      className="control"
                      value={selected}
                      onChange={(e) => {
                        const selected = e.target.value
                        setRows((prev) => prev.map((r, i) => (i === index ? { ...r, selected } : r)))
                      }}
                    >
                      <option value="">{t('choose')}</option>
                      <option value="skip">{t('skip')}</option>
                      {options[field].map((r) => (
                        <option value={r.id} key={r.id}>
                          {names[r.id]}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {error && (
            <span className="field-error" role="alert">
              {t(error)}
            </span>
          )}
          {known && (
            <span className="field-error" role="alert">
              {t(detail.code as keyof typeof exchangeText)} {line ? t('row') + ' · ' + line : ''}
            </span>
          )}
          {preview.isError && !known && <Problem reason={preview.error} />}
          <div className="dialog-actions">
            <Cancel onClick={close} disabled={preview.isPending} />
            <Submit busy={preview.isPending || reading} disabled={unavailable} icon={SearchCheck}>
              {t('review')}
            </Submit>
          </div>
        </form>
      </Dialog>
      {review && <BatchReview plan={review} names={names} close={close} back={() => setReview(undefined)} />}
    </>
  )
}
export function SourceImport({ project }: { project: ProjectDetail }) {
  const [open, show] = useState(false)
  const t = useText(exchangeText)
  return (
    <>
      <button className="button compact" type="button" onClick={() => show(true)}>
        <FolderInput size={15} aria-hidden />
        {t('button')}
      </button>
      {open && <ImportForm project={project} close={() => show(false)} />}
    </>
  )
}
