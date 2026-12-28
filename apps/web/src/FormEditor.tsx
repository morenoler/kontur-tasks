import {ordinaryType} from '../../../packages/contracts/src/ops-options.js'
import { useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import type { FormDraft, FormInfo, FormQuestion } from '../../../packages/contracts/src/forms.js'
import type { FieldKind, FieldValue, DisplayField } from '../../../packages/contracts/src/fields.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { useConfiguration } from './CustomFields'
import { instantValue, localMinute } from './field-model'
import { Loading } from './frame'
import { failure } from './identity'
import { common, useLocale, useText } from './locale'
import { Cancel, Dialog, Problem, Submit } from './ui'
import { useCommand, useInvalidate, useRefreshAccess, useSite } from './work-context'
import { formText } from './form-text'

type Target = {
  id: string
  kind: FieldKind
  name: string
  required: boolean
  options: DisplayField['options']
}
type Condition = NonNullable<FormQuestion['when']>
function WhenValue({
  target,
  value,
  update,
}: {
  target: Target
  value: FieldValue
  update: (v: FieldValue) => void
}) {
  const t = useText(formText)
  const base = useText(common)
  const { session } = useSite()
  const zone = session.user.timezone
  const label = t('equals')
  const { kind, options } = target
  if (kind === 'CHECKBOX')
    return (
      <label className="field">
        {label}
        <select
          className="control"
          value={String(value ?? '')}
          onChange={(e) => update(e.target.value ? e.target.value === 'true' : null)}
        >
          <option value="">—</option>
          <option value="true">{base('yes')}</option>
          <option value="false">{base('no')}</option>
        </select>
      </label>
    )
  if (kind === 'MULTI_SELECT') {
    const all = Array.isArray(value) ? value : []
    return (
      <fieldset className="field custom-options">
        <legend>{label}</legend>
        {options.map((o) => (
          <label className="check" key={o.id}>
            <input
              type="checkbox"
              checked={all.includes(o.id)}
              onChange={(e) => {
                const selected = e.target.checked ? [...all, o.id] : all.filter((v) => v !== o.id)
                update(options.filter((item) => selected.includes(item.id)).map((item) => item.id))
              }}
            />
            {o.name}
          </label>
        ))}
      </fieldset>
    )
  }
  if (kind === 'SINGLE_SELECT')
    return (
      <label className="field">
        {label}
        <select
          className="control"
          value={String(value ?? '')}
          onChange={(e) => update(e.target.value || null)}
        >
          <option value="">—</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </label>
    )
  const current =
    kind === 'DATETIME' && typeof value === 'string' ? localMinute(value, zone) : String(value ?? '')
  return (
    <label className="field">
      {label}
      {kind === 'DATETIME' && ' · ' + zone}
      <input
        type={
          kind === 'NUMBER'
            ? 'number'
            : kind === 'DATE'
              ? 'date'
              : kind === 'DATETIME'
                ? 'datetime-local'
                : 'text'
        }
        step={kind === 'NUMBER' ? 'any' : undefined}
        className="control"
        value={current}
        onChange={(e) => {
          const v = e.target.value
          update(
            !v
              ? null
              : kind === 'NUMBER'
                ? Number(v)
                : kind === 'DATETIME'
                  ? (instantValue(v, zone) ?? null)
                  : v,
          )
        }}
      />
    </label>
  )
}
const basic = [
  ['summary', 'TEXT'],
  ['description', 'LONG_TEXT'],
  ['start_date', 'DATE'],
  ['due_date', 'DATE'],
] as const
export default function FormEditor({
  project,
  initial,
  current,
  close,
}: {
  project: ProjectDetail
  initial?: FormInfo
  current?: FormInfo
  close: () => void
}) {
  const t = useText(formText)
  const { locale } = useLocale()
  const types = project.types.filter((type) => ordinaryType(type) && type.level >= 0)
  const [title, setTitle] = useState(initial?.title ?? '')
  const [mode, setMode] = useState<FormDraft['mode']>(initial?.mode ?? 'CREATORS')
  const [type, setType] = useState(
    initial?.type_id ?? types.find((t) => t.code === 'TASK')?.id ?? types[0]?.id ?? '',
  )
  const [questions, setQuestions] = useState<FormQuestion[]>(
    initial?.questions ?? [{ target: 'summary', label: t('summary'), key: 'subject', required: true }],
  )
  const configuration = useConfiguration(project.id, type)
  const refreshAccess = useRefreshAccess()
  const invalidate = useInvalidate()
  const refresh = () => invalidate('/projects/' + project.id + '/forms', '/audit')
  const save = useCommand(async () => {
    if (initial) await refresh()
    else await refreshAccess()
    close()
  })
  const stale = (!!initial && initial.version !== current?.version) || failure(save.error).status === 412
  const targets: Target[] = [
    ...basic.map(([id, kind]) => ({ id, kind, required: id === 'summary', options: [], name: t(id) })),
    ...(configuration.data?.fields ?? [])
      .filter((f) => f.writable && f.kind !== 'USER')
      .map((f) => ({ ...f, required: f.required && f.value === null })),
  ]
  const available = targets.filter((f) => !questions.some((q) => q.target === f.id))
  const target = (id: string) => targets.find((f) => f.id === id)
  const lookup = (when: Condition | undefined, index: number) => {
    const match = questions.slice(0, index).find((q) => q.key === when?.key)
    return match ? target(match.target) : undefined
  }
  const invalid = (q: FormQuestion, i: number) =>
    q.when &&
    (!lookup(q.when, i) ||
      q.when.equals == null ||
      q.when.equals === '' ||
      (Array.isArray(q.when.equals) && !q.when.equals.length))
  const complete =
    title.trim() && type && questions.every((q, i) => q.label.trim() && !invalid(q, i) && !!target(q.target))
  function update(i: number, patch: Partial<FormQuestion>) {
    setQuestions((all) => all.map((q, index) => (index === i ? { ...q, ...patch } : q)))
  }
  function move(i: number, delta: number) {
    const next = [...questions]
    next.splice(i + delta, 0, ...next.splice(i, 1))
    setQuestions(next)
  }
  function add() {
    const first = available.find((f) => f.required) ?? available[0]
    if (!first) return
    const key = 'q_' + crypto.randomUUID().replaceAll('-', '')
    setQuestions([...questions, { key, label: first.name, target: first.id, required: first.required }])
    requestAnimationFrame(() => document.getElementById(key)?.focus())
  }
  function submit() {
    if (!complete || stale || save.isPending || !configuration.data) return
    const body = { title: title.trim(), type_id: type, mode, questions }
    save.mutate(
      {
        path: initial ? '/forms/' + initial.id : '/forms',
        options: {
          method: initial ? 'PATCH' : 'POST',
          version: initial?.version,
          body: initial ? body : { ...body, project_id: project.id },
        },
      },
      { onError: () => void refresh() },
    )
  }
  return (
    <Dialog size="wide" title={t(initial ? 'edit' : 'add')} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <label className="field">
          {t('editTitle')}
          <input
            className="control"
            required
            maxLength={120}
            value={title}
            data-focus
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <div className="grid-pair">
          <label className="field">
            {t('issueType')}
            <select className="control" value={type} onChange={(e) => setType(e.target.value)}>
              {types.map((item) => (
                <option key={item.id} value={item.id}>
                  {locale === 'ru' ? item.name : item.name_en}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            {t('editMode')}
            <select
              className="control"
              value={mode}
              onChange={(e) => setMode(e.target.value as FormDraft['mode'])}
            >
              {(['CREATORS', 'MEMBERS', 'PUBLIC'] as const).map((m) => (
                <option key={m} value={m}>
                  {t(m)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {mode === 'PUBLIC' && <p className="note small">{t('publicHint')}</p>}
        <h3>{t('questions')}</h3>
        {configuration.isPending ? (
          <Loading />
        ) : configuration.error ? (
          <Problem reason={configuration.error} retry={() => void configuration.refetch()} />
        ) : (
          <>
            {questions.map((q, i) => {
              const position = i + 1
              const locked = target(q.target)?.required
              const source = lookup(q.when, i)
              return (
                <fieldset key={q.key} className="question-card">
                  <legend className="sr-only">
                    {t('question')} {position}
                  </legend>
                  <div className="question-top">
                    <strong>
                      {t('question')} {position}
                    </strong>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={t('up') + ' ' + position}
                      disabled={!i}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp size={16} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={t('down') + ' ' + position}
                      disabled={i === questions.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown size={16} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={t('remove') + ' ' + position}
                      disabled={q.target === 'summary'}
                      onClick={() => setQuestions(questions.filter((x) => x !== q))}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                  <div className="grid-pair">
                    <label className="field">
                      {t('questionLabel')}
                      <input
                        className="control"
                        aria-label={t('questionLabel') + ' ' + position}
                        id={q.key}
                        value={q.label}
                        maxLength={120}
                        required
                        onChange={(e) => update(i, { label: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      {t('field')}
                      <select
                        className="control"
                        aria-label={t('field') + ' ' + position}
                        value={q.target}
                        disabled={q.target === 'summary'}
                        onChange={(e) => {
                          const f = target(e.target.value)!
                          update(i, {
                            target: f.id,
                            label: q.label === target(q.target)?.name ? f.name : q.label,
                            required: f.required || q.required,
                            when: f.required ? undefined : q.when,
                          })
                        }}
                      >
                        {!target(q.target) && (
                          <option disabled value={q.target}>
                            {t('unavailableField')}
                          </option>
                        )}
                        {targets
                          .filter((f) => f.id === q.target || available.includes(f))
                          .map((f) => (
                            <option value={f.id} key={f.id}>
                              {f.name}
                              {f.required ? ' *' : ''}
                            </option>
                          ))}
                      </select>
                    </label>
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={q.required}
                      disabled={locked && q.required}
                      onChange={(e) =>
                        update(i, { required: e.target.checked, when: locked ? undefined : q.when })
                      }
                    />
                    {t('required')}
                  </label>
                  {((i > 0 && !locked) || q.when) && (
                    <div className="grid-pair">
                      <label className="field">
                        {t('display')}
                        <select
                          className="control"
                          value={q.when?.key ?? ''}
                          onChange={(e) =>
                            update(i, {
                              when: e.target.value ? { key: e.target.value, equals: null } : undefined,
                            })
                          }
                        >
                          <option value="">{t('always')}</option>
                          {q.when && !source && (
                            <option value={q.when.key} disabled>
                              {t('invalidCondition')}
                            </option>
                          )}
                          {questions.slice(0, i).map((prior, index) => (
                            <option key={prior.key} value={prior.key}>
                              {t('ifAnswer')} {index + 1} · {prior.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      {source && q.when && (
                        <WhenValue
                          target={source}
                          value={q.when.equals}
                          update={(equals) => update(i, { when: { key: q.when!.key, equals } })}
                        />
                      )}
                    </div>
                  )}
                  {q.when && !source && (
                    <p role="alert" className="field-error">
                      {t('invalidCondition')}
                    </p>
                  )}
                </fieldset>
              )
            })}
            <button
              className="button"
              type="button"
              onClick={add}
              disabled={!available.length || questions.length >= 100}
            >
              <Plus size={16} />
              {t('addQuestion')}
            </button>
            {available.some((f) => f.required) && (
              <p className="note">
                {t('missing')}{' '}
                {available
                  .filter((f) => f.required)
                  .map((f) => f.name)
                  .join(', ')}
              </p>
            )}
          </>
        )}
        {stale ? (
          <p className="note" role="alert">
            {t('conflict')}
          </p>
        ) : (
          save.isError && <Problem reason={save.error} />
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={stale || !complete || !configuration.data}>
            {t('save')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
