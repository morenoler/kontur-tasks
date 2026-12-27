import { Fragment, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { DisplayField, FieldConfiguration, FieldValue } from '../../../packages/contracts/src/fields.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { useSite } from './work-context'
import { common, useLocale, useText } from './locale'
import { issueText } from './issue-text'
import { formatDate } from './projects'
import { failure } from './identity'
import { fieldInput, fieldPatch, type Values } from './field-model'

export function useConfiguration(project: string, type: string, issueId?: string, version?: number) {
  const { key, api } = useSite()
  const path =
    '/projects/' +
    project +
    '/configuration?type_id=' +
    type +
    '&operation=' +
    (issueId ? 'EDIT&issue_id=' + issueId : 'CREATE')
  return useQuery({
    queryKey: [...key, path, version ?? 0],
    queryFn: ({ signal }) => api.request<FieldConfiguration>(path, { signal }),
    enabled: !!type,
  })
}

export function useCustomDraft(fields: DisplayField[]) {
  const { session } = useSite()
  const zone = session.user.timezone
  const [draft, setDraft] = useState<Values>({})
  const { body, errors } = fieldPatch(fields, draft, zone)
  return {
    fields,
    draft,
    zone,
    body,
    errors,
    valid: !Object.keys(errors).length,
    update: (id: string, value: FieldValue) => setDraft((old) => ({ ...old, [id]: value })),
  }
}
type CustomDraft = ReturnType<typeof useCustomDraft>
const labels = {
  fields: ['Дополнительные поля', 'Additional fields'],
  empty: ['Не выбрано', 'Not selected'],
  retired: ['Скрыт', 'Retired'],
  unavailable: ['Нет доступа', 'Unavailable'],
} as const

export function FieldText({
  field,
  project,
  value = field.value,
}: {
  field: DisplayField
  project?: ProjectDetail
  value?: FieldValue
}) {
  const { session } = useSite()
  const { locale } = useLocale()
  const t = useText(common)
  const f = useText(labels)
  if (value === null || value === '') return <>—</>
  if (typeof value === 'boolean') return <>{t(value ? 'yes' : 'no')}</>
  if (typeof value === 'number') return <>{value.toLocaleString(locale, { maximumFractionDigits: 16 })}</>
  const option = (id: string) => field.options.find((o) => o.id === id)?.name ?? id
  if (Array.isArray(value)) return <>{value.map(option).join(', ')}</>
  if (field.kind === 'SINGLE_SELECT') return <>{option(value)}</>
  if (field.kind === 'USER')
    return <>{project?.members.find((m) => m.id === value)?.name ?? f('unavailable')}</>
  if (field.kind === 'DATETIME' || field.kind === 'DATE')
    return <>{formatDate(value, locale, session.user.timezone, field.kind === 'DATETIME')}</>
  if (field.kind === 'URL' && /^https?:\/\//i.test(value))
    return (
      <a href={value} target="_blank" rel="noopener noreferrer">
        {value}
      </a>
    )
  return <span className="custom-content">{value}</span>
}
export function CustomDetails({ fields, project }: { fields: DisplayField[]; project?: ProjectDetail }) {
  return (
    <>
      {fields.map((f) => (
        <Fragment key={f.id}>
          <dt>{f.name}</dt>
          <dd>
            <FieldText field={f} project={project} />
          </dd>
        </Fragment>
      ))}
    </>
  )
}
export function FieldInputs({
  model,
  project,
  checked,
  error,
  formLegend,
}: {
  formLegend?: string
  model: Pick<CustomDraft, 'fields' | 'draft' | 'zone' | 'update' | 'errors'>
  project?: ProjectDetail
  checked: boolean
  error?: unknown
}) {
  const t = useText(issueText)
  const base = useText(common)
  const label = useText(labels)
  const { fields, draft, zone, update } = model
  if (!fields.length) return null
  return (
    <fieldset className="custom-fields">
      <legend>{formLegend ?? label('fields')}</legend>
      {fields.map((f) => {
        const { id, kind, name } = f
        const raw = Object.hasOwn(draft, id) ? draft[id]! : fieldInput(f, zone)
        const value = String(raw ?? '')
        const selected = Array.isArray(raw) ? raw : []
        const invalid = checked && model.errors[id]
        const rejected = failure(error).errors?.find(
          (e) => e.field === (formLegend ? 'answers.' : 'custom_fields.') + id,
        )
        const message =
          invalid === 'required' || rejected?.code === 'REQUIRED'
            ? t('required')
            : invalid || rejected
              ? t('serverInvalid')
              : ''
        const commonProps = {
          name: 'cf[' + id + ']',
          className: 'control',
          required: f.required,
          'aria-invalid': !!message,
          'aria-label': name,
        }
        const problem = message && (
          <span className="field-error" role="alert">
            {message}
          </span>
        )
        const title = (
          <span>
            {name}
            {f.required && <span aria-hidden> *</span>}
            {kind === 'DATETIME' && <small className="muted"> · {zone}</small>}
          </span>
        )
        if (!f.writable)
          return (
            <div key={id} className="field">
              {title}
              <div className="custom-content">
                <FieldText field={f} project={project} />
              </div>
            </div>
          )
        if (kind === 'MULTI_SELECT')
          return (
            <fieldset key={id} className="field custom-options">
              <legend>{title}</legend>
              {f.options.map((o) => (
                <label key={o.id} className="check">
                  <input
                    type="checkbox"
                    disabled={!o.active && !selected.includes(o.id)}
                    checked={selected.includes(o.id)}
                    onChange={(e) =>
                      update(id, e.target.checked ? [...selected, o.id] : selected.filter((v) => v !== o.id))
                    }
                  />
                  {o.name}
                  {!o.active && ' · ' + label('retired')}
                </label>
              ))}
              {problem}
            </fieldset>
          )
        const text = (v: string) => update(id, v || null)
        const type =
          kind === 'URL' ? 'url' : kind === 'DATE' ? 'date' : kind === 'DATETIME' ? 'datetime-local' : 'text'
        return (
          <label key={id} className="field">
            {title}
            {kind === 'LONG_TEXT' ? (
              <textarea {...commonProps} rows={3} value={value} onChange={(e) => text(e.target.value)} />
            ) : ['SINGLE_SELECT', 'USER', 'CHECKBOX'].includes(kind) ? (
              <select
                {...commonProps}
                value={value}
                onChange={(e) => {
                  const next = e.target.value
                  update(id, !next ? null : kind === 'CHECKBOX' ? next === 'true' : next)
                }}
              >
                <option value="">{label('empty')}</option>
                {kind === 'USER' ? (
                  <>
                    {value && !project?.members.some((m) => m.id === value) && (
                      <option value={value} disabled>
                        {label('unavailable')}
                      </option>
                    )}
                    {project?.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </>
                ) : kind === 'CHECKBOX' ? (
                  <>
                    <option value="true">{base('yes')}</option>
                    <option value="false">{base('no')}</option>
                  </>
                ) : (
                  f.options.map((o) => (
                    <option key={o.id} value={o.id} disabled={!o.active}>
                      {o.name}
                      {!o.active && ' · ' + label('retired')}
                    </option>
                  ))
                )}
              </select>
            ) : (
              <input
                {...commonProps}
                type={type}
                inputMode={kind === 'NUMBER' ? 'decimal' : undefined}
                value={value}
                onChange={(e) => text(e.target.value)}
                autoComplete="off"
              />
            )}
            {problem}
          </label>
        )
      })}
    </fieldset>
  )
}
