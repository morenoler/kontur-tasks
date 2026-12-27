import { useState, type FormEvent } from 'react'
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import type { DisplayField } from '../../../packages/contracts/src/fields.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { WorkflowAction, Condition } from '../../../packages/contracts/src/workflow-rules.js'
import type { WorkflowArc } from '../../../packages/contracts/src/workflows.js'
import { projectActions } from '../../../packages/contracts/src/project-actions.js'
import { useText } from './locale'
import { actionLabels } from './policy-text'
import { projectText } from './project-text'
import { fieldText, roles } from './field-text'
import { useCatalogLabel } from './project-context'
import { FieldInputs, useCustomDraft } from './CustomFields'
import { Cancel, requireConfirmation } from './ui'
import { systemFields, workflowText } from './workflow-text'
import { newArc, replaceAt, transitionForm } from './workflow-graph'
import type { ViewProps } from './WorkflowStates'

type RuleProps<T> = {
  items: T[]
  fields: DisplayField[]
  update: (items: T[]) => void
}
const conditionTypes = ['role', 'permission', 'assigned_to_me', 'has_field', 'children_done'] as const
const actionTypes = ['flag', 'assign', 'set', 'notify'] as const
function GuardList({ items, fields, update }: RuleProps<Condition>) {
  const t = useText(workflowText)
  const role = useText(projectText)
  const permission = useText(actionLabels)
  const [op, pick] = useState<Condition['op']>('role')
  const add = () => {
    const rule: Condition =
      op === 'role'
        ? { op, role: 'member' }
        : op === 'permission'
          ? { op, action: 'issue.transition' }
          : op === 'has_field'
            ? { op, field: 'due_date' }
            : { op }
    update([...items, rule])
  }
  return (
    <fieldset className="wf-rule">
      <legend>{t('conditions')}</legend>
      <p className="small muted">{t('allRequired')}</p>
      {items.map((rule, i) => (
        <div className="wf-row" key={i}>
          <span>{t(rule.op)}</span>
          {rule.op === 'permission' && (
            <select
              className="control"
              aria-label={t('permission')}
              value={rule.action}
              onChange={(e) =>
                update(replaceAt(items, i, { ...rule, action: e.target.value as typeof rule.action }))
              }
            >
              {projectActions.map((a) => (
                <option key={a} value={a}>
                  {permission(a)}
                </option>
              ))}
            </select>
          )}
          {rule.op === 'role' && (
            <select
              className="control"
              aria-label={t('role')}
              value={rule.role}
              onChange={(e) =>
                update(replaceAt(items, i, { ...rule, role: e.target.value as typeof rule.role }))
              }
            >
              {roles.map((r) => (
                <option key={r} value={r}>
                  {role(r)}
                </option>
              ))}
            </select>
          )}
          {rule.op === 'has_field' && (
            <select
              className="control"
              aria-label={t('has_field')}
              value={rule.field}
              onChange={(e) => update(replaceAt(items, i, { ...rule, field: e.target.value }))}
            >
              {!systemFields.some((k) => k === rule.field) && !fields.some((k) => k.id === rule.field) && (
                <option value={rule.field}>{t('unknown')}</option>
              )}
              {systemFields.map((id) => (
                <option key={id} value={id}>
                  {t(id)}
                </option>
              ))}
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={t('removeCondition') + ' ' + t(rule.op)}
            onClick={() => update(replaceAt(items, i))}
          >
            <X size={16} aria-hidden />
          </button>
        </div>
      ))}
      <div className="wf-controls">
        <select
          className="control"
          aria-label={t('chooseCondition')}
          value={op}
          onChange={(e) => pick(e.target.value as typeof op)}
        >
          {conditionTypes.map((k) => (
            <option key={k} value={k}>
              {t(k)}
            </option>
          ))}
        </select>
        <button type="button" className="button compact" disabled={items.length >= 32} onClick={add}>
          <Plus size={15} aria-hidden />
          {t('addCondition')}
        </button>
      </div>
    </fieldset>
  )
}

function Effects({ items, fields, update }: RuleProps<WorkflowAction>) {
  const t = useText(workflowText)
  const [op, pick] = useState<WorkflowAction['op']>('flag')
  const remaining = fields.filter(
    (f) => f.writable && !items.some((a) => a.op === 'set' && a.field_id === f.id),
  )
  const recipients = ['reporter', 'creator', 'assignee'] as const
  const available = recipients.filter((to) => !items.some((a) => a.op === 'notify' && a.to === to))
  function canAdd(kind: WorkflowAction['op']) {
    if (kind === 'set') return !!remaining.length
    if (kind === 'notify') return !!available.length
    return !items.some((a) => a.op === kind)
  }
  const selected = canAdd(op) ? op : actionTypes.find(canAdd)
  function add() {
    if (!selected) return
    const effect: WorkflowAction =
      selected === 'set'
        ? { op: selected, field_id: remaining[0]!.id, value: null }
        : selected === 'assign'
          ? { op: selected, to: 'current' }
          : selected === 'notify'
            ? { op: selected, to: available[0]! }
            : { op: selected, value: true }
    update([...items, effect])
  }
  return (
    <fieldset className="wf-rule">
      <legend>{t('actions')}</legend>
      {items.map((step, i) => (
        <div className="wf-row" key={i}>
          <span>{t(step.op)}</span>
          {step.op === 'set' && (
            <select
              className="control"
              aria-label={t('set')}
              value={step.field_id}
              onChange={(e) =>
                update(replaceAt(items, i, { ...step, field_id: e.target.value, value: null }))
              }
            >
              {!fields.some((f) => f.writable && f.id === step.field_id) && (
                <option value={step.field_id}>{t('unknown')}</option>
              )}
              {fields
                .filter((f) => f.writable && (f.id === step.field_id || remaining.includes(f)))
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
            </select>
          )}
          {step.op === 'assign' && (
            <select
              className="control"
              aria-label={t('assign')}
              value={step.to}
              onChange={(e) => update(replaceAt(items, i, { ...step, to: e.target.value as typeof step.to }))}
            >
              <option value="current">{t('current')}</option>
              <option value="reporter">{t('reporter')}</option>
            </select>
          )}
          {step.op === 'notify' && (
            <select
              className="control"
              aria-label={t('notify')}
              value={step.to}
              onChange={(e) => update(replaceAt(items, i, { ...step, to: e.target.value as typeof step.to }))}
            >
              {recipients
                .filter((to) => to === step.to || available.includes(to))
                .map((to) => (
                  <option value={to} key={to}>
                    {t(to)}
                  </option>
                ))}
            </select>
          )}
          {step.op === 'flag' && (
            <select
              className="control"
              aria-label={t('flag')}
              value={step.value ? '1' : '0'}
              onChange={(e) => update(replaceAt(items, i, { ...step, value: e.target.value === '1' }))}
            >
              <option value="1">{t('mark')}</option>
              <option value="0">{t('unmark')}</option>
            </select>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={t('removeAction') + ' ' + t(step.op)}
            onClick={() => update(replaceAt(items, i))}
          >
            <X size={16} aria-hidden />
          </button>
        </div>
      ))}
      {selected && (
        <div className="wf-controls">
          <select
            className="control"
            aria-label={t('chooseAction')}
            value={selected}
            onChange={(e) => pick(e.target.value as typeof op)}
          >
            {actionTypes.map((k) => (
              <option key={k} value={k} disabled={!canAdd(k)}>
                {t(k)}
              </option>
            ))}
          </select>
          <button className="button compact" type="button" disabled={items.length >= 32} onClick={add}>
            <Plus size={15} aria-hidden />
            {t('addAction')}
          </button>
        </div>
      )}
    </fieldset>
  )
}

type Screen = WorkflowArc['form']['fields']
function ScreenRules({
  fields,
  value,
  update,
}: {
  fields: DisplayField[]
  value: Screen
  update: (fields: Screen) => void
}) {
  const t = useText(workflowText)
  const fieldLabel = useText(fieldText)
  const item = (f: DisplayField) => ({ id: f.id, required: f.required })
  const reorder = (i: number, to: number) => {
    if (!value) return
    const next = [...value]
    next.splice(to, 0, ...next.splice(i, 1))
    update(next)
  }
  return (
    <fieldset className="wf-rule">
      <legend>{t('screen')}</legend>
      <label className="check">
        <input
          type="checkbox"
          checked={!!value}
          onChange={(e) => update(e.target.checked ? fields.map(item) : undefined)}
        />
        {t('customize')}
      </label>
      <p className="small muted">{t(value ? 'availableFields' : 'defaults')}</p>
      {value &&
        [
          ...value.map((x) => x.id),
          ...fields.filter((f) => !value.some((x) => x.id === f.id)).map((f) => f.id),
        ].map((id) => {
          const field = fields.find((f) => f.id === id),
            name = field?.name ?? t('unknown'),
            i = value.findIndex((f) => f.id === id)
          return (
            <div className="wf-field" key={id}>
              <label className="check">
                <input
                  type="checkbox"
                  aria-label={t('show') + ' ' + name}
                  checked={i !== -1}
                  disabled={field?.required && i !== -1}
                  onChange={(e) =>
                    update(
                      e.target.checked && field ? [...value, item(field)] : value.filter((x) => x.id !== id),
                    )
                  }
                />
                {name}
              </label>
              {i !== -1 && (
                <>
                  <label className="check">
                    <input
                      type="checkbox"
                      aria-label={t('required') + ' ' + name}
                      checked={!!field?.required || !!value[i]?.required}
                      disabled={!field?.writable || field.required}
                      onChange={(e) => update(replaceAt(value, i, { id, required: e.target.checked }))}
                    />
                    {fieldLabel('required')}
                  </label>
                  <div className="wf-icons">
                    {[-1, 1].map((delta) => (
                      <button
                        key={delta}
                        type="button"
                        className="icon-button"
                        aria-label={t(delta === 1 ? 'moveDown' : 'moveUp') + ' ' + name}
                        disabled={i + delta < 0 || i + delta >= value.length}
                        onClick={() => reorder(i, i + delta)}
                      >
                        {delta === 1 ? (
                          <ArrowDown size={14} aria-hidden />
                        ) : (
                          <ArrowUp size={14} aria-hidden />
                        )}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )
        })}
    </fieldset>
  )
}

export function ArcEditor({
  view,
  data,
  index,
  project,
  apply,
  close,
}: ViewProps & {
  index: number
  project: ProjectDetail
  apply: (arc: WorkflowArc) => void
  close: () => void
}) {
  const t = useText(workflowText)
  const label = useCatalogLabel()
  const { graph } = data
  const [arc, edit] = useState<WorkflowArc>(() => graph.transitions[index] ?? newArc(graph))
  const [checked, check] = useState(false)
  const writes = arc.actions.items.filter((a) => a.op === 'set')
  const written = (id: string) => writes.some((a) => a.field_id === id)
  const custom = useCustomDraft(
    writes.flatMap((a) => {
      const field = view.fields.find((f) => f.id === a.field_id)
      return field ? [{ ...field, value: a.value }] : []
    }),
  )
  const form = transitionForm(arc, view.statuses)
  const duplicate = graph.transitions.some(
    (row, i) => i !== index && row.code === arc.code && row.from_status_id === arc.from_status_id,
  )
  function save(event: FormEvent) {
    event.preventDefault()
    check(true)
    if (!custom.valid || duplicate || !arc.name.trim()) return
    const values = custom.body.custom_fields ?? {}
    const items = arc.actions.items.map((a) =>
      a.op === 'set' && Object.hasOwn(values, a.field_id) ? { ...a, value: values[a.field_id]! } : a,
    )
    apply({
      ...arc,
      name: arc.name.trim(),
      name_en: arc.name_en.trim() || arc.name.trim(),
      actions: { version: 1, items },
      form,
    })
  }
  return (
    <form className="wf-block" onKeyDown={requireConfirmation} onSubmit={save}>
      <h3>{t(graph.transitions[index] ? 'editArc' : 'addArc')}</h3>
      <div className="wf-pair">
        {(['from_status_id', 'to_status_id'] as const).map((k) => (
          <label className="field" key={k}>
            {t(k === 'from_status_id' ? 'from' : 'to')}
            <select
              className="control"
              value={arc[k]}
              onChange={(e) => edit({ ...arc, [k]: e.target.value })}
            >
              {graph.states.map((s) => {
                const entry = view.statuses.find((status) => s.status_id === status.id)
                return (
                  <option value={s.status_id} key={s.status_id}>
                    {entry ? label(entry) : s.status_id}
                  </option>
                )
              })}
            </select>
          </label>
        ))}
      </div>
      {form.resolution_id && <p className="wf-pass">{t('resolution')}</p>}
      <div className="wf-pair">
        <label className="field">
          {t('name')}
          <input
            className="control"
            required
            maxLength={120}
            value={arc.name}
            onChange={(e) => edit({ ...arc, name: e.target.value })}
          />
        </label>
        <label className="field">
          {t('nameEn')}
          <input
            className="control"
            maxLength={120}
            placeholder={arc.name}
            value={arc.name_en}
            onChange={(e) => edit({ ...arc, name_en: e.target.value })}
          />
        </label>
      </div>
      <label className="field">
        <span>{t('code')}</span>
        <input
          className="control"
          aria-label={t('code')}
          value={arc.code}
          pattern="[A-Z][A-Z0-9_]{0,79}"
          maxLength={80}
          required
          onChange={(e) => edit({ ...arc, code: e.target.value.toUpperCase() })}
        />
        <small className={duplicate ? 'field-error' : 'muted'}>
          {t(duplicate ? 'duplicateCode' : 'codeHint')}
        </small>
      </label>
      <GuardList
        fields={view.fields}
        items={arc.conditions.all}
        update={(all) => edit({ ...arc, conditions: { version: 1, all } })}
      />
      <Effects
        fields={view.fields}
        items={arc.actions.items}
        update={(items) => {
          const sources = items.filter((a) => a.op === 'set').map((a) => a.field_id)
          edit({
            ...arc,
            actions: { version: 1, items },
            form: { ...arc.form, fields: arc.form.fields?.filter((f) => !sources.includes(f.id)) },
          })
        }}
      />
      <FieldInputs model={custom} project={project} checked={checked} />
      <ScreenRules
        fields={view.fields.filter((f) => !written(f.id))}
        value={arc.form.fields}
        update={(fields) => edit({ ...arc, form: { ...arc.form, fields } })}
      />
      <footer className="wf-footer">
        <Cancel onClick={close} />
        <button type="submit" disabled={duplicate || !arc.name.trim()} className="button primary">
          {t('applyArc')}
        </button>
      </footer>
    </form>
  )
}
