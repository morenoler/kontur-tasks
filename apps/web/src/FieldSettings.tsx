import { ArrowDown, ArrowUp, Pencil, Plus, Replace, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type {
  FieldDefinition,
  FieldEstimate,
  FieldKind,
  NewField,
} from '../../../packages/contracts/src/fields.js'
import type { ProjectDetail, ProjectRole } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { common, useText } from './locale'
import { projectText } from './project-text'
import { failure } from './identity'
import { Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, usePages, useRefreshAccess, useSite } from './work-context'
import { fieldText, isSelect, kinds, roles } from './field-text'
import FieldScope, { emptyScope } from './FieldScope'
import './styles/fields.css'

const defaultField = (): NewField => ({
  name: '',
  kind: 'TEXT',
  options: [],
  contexts: [emptyScope()],
  read_roles: ['project_admin', 'member', 'viewer'],
  write_roles: ['project_admin', 'member'],
})

type EditorProps = { path: string; project?: ProjectDetail; field?: FieldDefinition; close: () => void }

function useSaveField(close: () => void) {
  const { notify } = useSite()
  const t = useText(fieldText)
  const refresh = useRefreshAccess()
  return useCommand<FieldDefinition>(async () => {
    close()
    await refresh(true)
    notify(t('saved'))
  })
}
function FieldRoles({ field, update }: { field: NewField; update: (data: Partial<NewField>) => void }) {
  const t = useText(fieldText)
  const p = useText(projectText)
  function toggle(role: ProjectRole, mode: 'read_roles' | 'write_roles', active: boolean) {
    const next = (list: ProjectRole[], include: boolean) => [
      ...list.filter((r) => r !== role),
      ...(include ? [role] : []),
    ]
    if (mode === 'read_roles')
      update({
        read_roles: next(field.read_roles, active),
        ...(!active && { write_roles: next(field.write_roles, false) }),
      })
    else
      update({
        write_roles: next(field.write_roles, active),
        ...(active && { read_roles: next(field.read_roles, true) }),
      })
  }
  return (
    <fieldset className="field-scope">
      <legend>{t('roles')}</legend>
      <div className="rules-row field-hint">
        <span>{t('role')}</span>
        <span>{t('read')}</span>
        <span>{t('write')}</span>
      </div>
      {roles.map((role) => (
        <div key={role} className="rules-row">
          <span>{p(role)}</span>
          {(['read_roles', 'write_roles'] as const).map((mode) => (
            <input
              type="checkbox"
              key={mode}
              checked={field[mode].includes(role)}
              aria-label={t(mode === 'read_roles' ? 'read' : 'write') + ' · ' + p(role)}
              onChange={(e) => toggle(role, mode, e.target.checked)}
            />
          ))}
        </div>
      ))}
    </fieldset>
  )
}

function FieldOptions({
  options,
  set,
}: {
  options: NewField['options']
  set: (options: NewField['options']) => void
}) {
  const t = useText(fieldText)
  const base = useText(common)
  const move = (i: number, d: number) => {
    const list = [...options]
    list.splice(i + d, 0, ...list.splice(i, 1))
    set(list)
  }
  return (
    <fieldset className="field-scope">
      <legend>{t('options')}</legend>
      <p className="muted small">{t('optionHint')}</p>
      {options.map((option, i) => {
        const edit = (patch: { name?: string; active?: boolean }) =>
          set(options.map((o, j) => (i === j ? { ...o, ...patch } : o)))
        const id = String(i + 1)
        return (
          <div key={option.id ?? id} className="field-choice">
            <input
              className="control"
              aria-label={t('option') + ' ' + id}
              value={option.name}
              required
              maxLength={120}
              onChange={(e) => edit({ name: e.target.value })}
            />
            <button
              className="icon-button"
              type="button"
              aria-label={t('up') + ' · ' + id}
              disabled={i === 0}
              onClick={() => move(i, -1)}
            >
              <ArrowUp size={16} />
            </button>
            <button
              className="icon-button"
              type="button"
              aria-label={t('down') + ' · ' + id}
              disabled={i === options.length - 1}
              onClick={() => move(i, 1)}
            >
              <ArrowDown size={16} />
            </button>
            {option.id ? (
              <label className="check">
                <input
                  type="checkbox"
                  checked={option.active}
                  onChange={(e) => edit({ active: e.target.checked })}
                />
                {t('optionActive')}
              </label>
            ) : (
              <button
                className="icon-button"
                type="button"
                aria-label={base('delete') + ' · ' + id}
                disabled={options.length === 1}
                onClick={() => set(options.filter((_, j) => i !== j))}
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
        )
      })}
      <button
        className="button compact"
        type="button"
        disabled={options.length >= 200}
        onClick={() => set([...options, { name: '', active: true }])}
      >
        <Plus size={15} />
        {t('addOption')}
      </button>
    </fieldset>
  )
}

function EditField({ field, project, path, close }: EditorProps) {
  const t = useText(fieldText)
  const base = useText(common)
  const [input, setInput] = useState<NewField>(() => {
    if (!field) return defaultField()
    const { name, kind, contexts, options, read_roles, write_roles } = field
    return { name, kind, contexts, options, read_roles, write_roles }
  })
  const [active, setActive] = useState(field?.active ?? true)
  const update = (patch: Partial<NewField>) => setInput((old) => ({ ...old, ...patch }))
  const save = useSaveField(close)
  const problem = failure(save.error).errors?.[0]
  const hint =
    problem?.code === 'AMBIGUOUS'
      ? 'conflict'
      : problem?.code === 'IN_USE'
        ? 'inUse'
        : problem?.field === 'default_value'
          ? 'invalidDefault'
          : problem?.field === 'options'
            ? 'invalidOptions'
            : problem?.field === 'write_roles'
              ? 'invalidRole'
              : null
  const { kind, ...rest } = input
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!input.name.trim() || save.isPending) return
    save.mutate(
      field
        ? {
            path: path + '/' + field.id,
            options: { method: 'PATCH', version: field.version, body: { ...rest, active } },
          }
        : { path, options: { method: 'POST', body: input } },
    )
  }
  return (
    <Dialog title={t(field ? 'edit' : 'create')} size="wide" onClose={close} busy={save.isPending}>
      <form className="dialog-form field-editor" onSubmit={submit} onKeyDownCapture={requireConfirmation}>
        <div className="grid-pair">
          <label className="field">
            {t('name')}
            <input
              className="control"
              required
              data-focus
              maxLength={120}
              value={input.name}
              onChange={(e) => update({ name: e.target.value })}
            />
          </label>
          <label className="field">
            {t('kind')}
            <select
              className="control"
              disabled={!!field}
              value={kind}
              onChange={(e) => {
                const next = e.target.value as FieldKind
                update({
                  kind: next,
                  options: isSelect(next)
                    ? input.options.length
                      ? input.options
                      : [{ name: '', active: true }]
                    : [],
                  contexts: input.contexts.map((c) => ({ ...c, default_value: null })),
                })
              }}
            >
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {t(k)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {field && (
          <label className="check">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            {t('active')}
          </label>
        )}
        {isSelect(kind) && <FieldOptions options={input.options} set={(options) => update({ options })} />}
        {input.contexts.map((context, index) => (
          <FieldScope
            key={index}
            project={project}
            context={context}
            index={index}
            kind={kind}
            options={input.options}
            update={(next) => update({ contexts: input.contexts.map((c, i) => (i === index ? next : c)) })}
            remove={
              input.contexts.length > 1
                ? () => update({ contexts: input.contexts.filter((_, i) => i !== index) })
                : undefined
            }
          />
        ))}
        <button
          type="button"
          className="button compact scope-add"
          disabled={input.contexts.length >= 200}
          onClick={() => update({ contexts: [...input.contexts, emptyScope()] })}
        >
          <Plus size={15} />
          {t('addScope')}
        </button>
        <FieldRoles field={input} update={update} />
        {save.isError && <Problem reason={save.error}>{hint && t(hint)}</Problem>}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!input.name.trim()}>
            {base('save')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

function ConvertField({ field, path, close }: EditorProps & { field: FieldDefinition }) {
  const t = useText(fieldText)
  const save = useSaveField(close)
  const [kind, setKind] = useState<FieldKind>(field.kind === 'TEXT' ? 'NUMBER' : 'TEXT')
  const [choices, setChoices] = useState('')
  const [plan, setPlan] = useState<FieldEstimate>()
  const preview = useCommand<FieldEstimate>((next) => setPlan(next))
  const busy = save.isPending || preview.isPending
  const needsOptions = isSelect(kind) && !isSelect(field.kind)
  const body = {
    kind,
    ...(needsOptions && {
      labels: choices
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    }),
  }
  const resource = path + '/' + field.id
  const reset = () => {
    setPlan(undefined)
    preview.reset()
    save.reset()
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (plan?.preview)
      save.mutate(
        {
          path: resource + '/migrate',
          options: { method: 'POST', body: { ...body, preview: plan.preview }, version: field.version },
        },
        { onError: () => setPlan(undefined) },
      )
    else {
      save.reset()
      preview.mutate({ path: resource + '/preview', options: { method: 'POST', body } })
    }
  }
  return (
    <Dialog title={t('convert')} onClose={close} busy={busy}>
      <form className="dialog-form" onSubmit={submit} onKeyDownCapture={requireConfirmation}>
        <strong>
          {field.name} · {t(field.kind)}
        </strong>
        <p className="muted">{t('conversionHelp')}</p>
        <label className="field">
          {t('target')}
          <select
            className="control"
            value={kind}
            disabled={busy}
            onChange={(e) => {
              reset()
              setKind(e.target.value as FieldKind)
            }}
          >
            {kinds
              .filter((k) => k !== field.kind)
              .map((k) => (
                <option key={k} value={k}>
                  {t(k)}
                </option>
              ))}
          </select>
        </label>
        {needsOptions && (
          <label className="field">
            {t('labels')}
            <textarea
              className="control"
              required
              disabled={busy}
              rows={4}
              value={choices}
              onChange={(e) => {
                setChoices(e.target.value)
                reset()
              }}
            />
          </label>
        )}
        {plan && (
          <div className="note" role="status">
            {t('count')} · {plan.count}
            <br />
            {t('invalid')} · {plan.invalid}
            {!!plan.invalid && <p>{t('mismatch')}</p>}
          </div>
        )}
        {preview.isError && <Problem reason={preview.error} />}
        {save.isError && (
          <Problem reason={save.error}>{failure(save.error).status === 409 && t('changed')}</Problem>
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={busy} />
          <Submit busy={busy}>{t(plan?.preview ? 'apply' : 'preview')}</Submit>
        </div>
      </form>
    </Dialog>
  )
}

export default function FieldSettings({ project }: { project?: ProjectDetail }) {
  const t = useText(fieldText)
  const path = project ? '/projects/' + project.id + '/fields' : '/fields'
  const list = usePages<FieldDefinition>(path + '?limit=50')
  const [editing, setEdit] = useState<FieldDefinition | 'new' | null>(null)
  const [converting, setConvert] = useState<FieldDefinition | null>(null)
  const title = t(project ? 'heading' : 'common')
  return (
    <section className="project-section field-settings" aria-label={title}>
      <header>
        <h2>{title}</h2>
        <button type="button" className="button compact" onClick={() => setEdit('new')}>
          <Plus size={16} />
          {t('create')}
        </button>
      </header>
      {!project && <p className="muted small">{t('sharedHelp')}</p>}
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : !list.items.length ? (
        <p className="muted small">{t('empty')}</p>
      ) : (
        <ul>
          {list.items.map((f) => (
            <li key={f.id}>
              <div>
                <strong>{f.name}</strong>
                <div className="muted small">
                  {t(f.kind)} · {t('contexts')} {f.contexts.length}
                  {!f.active && ' · ' + t('hidden')}
                </div>
              </div>
              {f.active && (
                <button
                  type="button"
                  className="icon-button"
                  title={t('convert')}
                  aria-label={t('convert') + ' · ' + f.name}
                  onClick={() => setConvert(f)}
                >
                  <Replace size={16} />
                </button>
              )}
              <button
                type="button"
                className="icon-button"
                title={t('edit')}
                aria-label={t('edit') + ' · ' + f.name}
                onClick={() => setEdit(f)}
              >
                <Pencil size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <More list={list} />
      {editing && (
        <EditField
          path={path}
          project={project}
          field={editing === 'new' ? undefined : editing}
          close={() => setEdit(null)}
        />
      )}
      {converting && <ConvertField path={path} field={converting} close={() => setConvert(null)} />}
    </section>
  )
}
