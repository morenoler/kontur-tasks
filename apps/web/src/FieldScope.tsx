import type { FieldContext, FieldKind, FieldValue, NewField } from '../../../packages/contracts/src/fields.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { useProject, useProjects, useCatalogLabel } from './project-context'
import { useSite } from './work-context'
import { useText, common } from './locale'
import { More } from './ui'
import { fieldText, operations, isSelect } from './field-text'
import { localMinute, instantValue } from './field-model'

export function emptyScope(): FieldContext {
  return {
    project_id: null,
    type_id: null,
    default_value: null,
    screens: operations
      .filter((op) => op !== 'TRANSITION')
      .map((operation) => ({ operation, position: 10, required: false })),
  }
}

type ScopeProps = {
  project?: ProjectDetail
  context: FieldContext
  kind: FieldKind
  options: NewField['options']
  index: number
  update: (scope: FieldContext) => void
  remove?: () => void
}

function DefaultValue({ context, kind, options, project, update }: Omit<ScopeProps, 'index'>) {
  const t = useText(fieldText)
  const base = useText(common)
  const { session } = useSite()
  const zone = session.user.timezone
  const value = context.default_value
  const set = (v: FieldValue) => update({ ...context, default_value: v })
  const multi = kind === 'MULTI_SELECT'
  const selectOptions = options.filter((o) => o.active && o.id)
  const text = String(value ?? '')
  if (isSelect(kind) && !selectOptions.length) return <p className="field-hint">{t('saveFirst')}</p>
  if (kind === 'USER' && !project) return null
  return (
    <label className="field">
      {t('defaultValue')}
      {kind === 'DATETIME' && ' · ' + zone}
      {isSelect(kind) ? (
        <select
          multiple={multi}
          className="control"
          value={multi ? (Array.isArray(value) ? value : []) : text}
          onChange={(e) =>
            set(multi ? Array.from(e.target.selectedOptions, (o) => o.value) : e.target.value || null)
          }
        >
          {!multi && <option value="">{t('noDefault')}</option>}
          {selectOptions.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      ) : kind === 'CHECKBOX' || kind === 'USER' ? (
        <select
          className="control"
          value={text}
          onChange={(e) => {
            const choice = e.target.value
            set(!choice ? null : kind === 'CHECKBOX' ? choice === 'true' : choice)
          }}
        >
          <option value="">{t('noDefault')}</option>
          {kind === 'CHECKBOX' ? (
            <>
              <option value="true">{base('yes')}</option>
              <option value="false">{base('no')}</option>
            </>
          ) : (
            project?.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))
          )}
        </select>
      ) : kind === 'LONG_TEXT' ? (
        <textarea className="control" value={text} onChange={(e) => set(e.target.value || null)} />
      ) : (
        <input
          className="control"
          type={
            kind === 'NUMBER'
              ? 'number'
              : kind === 'DATE'
                ? 'date'
                : kind === 'DATETIME'
                  ? 'datetime-local'
                  : kind === 'URL'
                    ? 'url'
                    : 'text'
          }
          step={kind === 'NUMBER' ? 'any' : undefined}
          value={kind === 'DATETIME' && text ? localMinute(text, zone) : text}
          onChange={(e) => {
            const raw = e.target.value
            if (!raw) set(null)
            else if (kind === 'NUMBER') set(Number(raw))
            else if (kind === 'DATETIME') {
              const instant = instantValue(raw, zone)
              if (instant !== undefined) set(instant)
            } else set(raw)
          }}
        />
      )}
    </label>
  )
}

export default function FieldScope(props: ScopeProps) {
  const { context, project, index, update, remove, kind } = props
  const t = useText(fieldText)
  const label = useCatalogLabel()
  const projects = useProjects()
  const available = projects.items.filter((p) => p.permissions.includes('project.configure'))
  const source = useProject(project ? undefined : (context.project_id ?? available[0]?.id))
  const types = project?.types ?? source.data?.types ?? []
  const local = project ?? (context.project_id ? source.data : undefined)
  const { screens } = context
  return (
    <fieldset className="field-scope">
      <legend>
        {t('scope')} {index + 1}
      </legend>
      <div className="grid-pair">
        {!project && (
          <label className="field">
            {t('project')}
            <select
              className="control"
              value={context.project_id ?? ''}
              onChange={(e) =>
                update({
                  ...context,
                  project_id: e.target.value || null,
                  type_id: null,
                  default_value: kind === 'USER' ? null : context.default_value,
                })
              }
            >
              <option value="">{t('anyProject')}</option>
              {available.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.key} · {p.name}
                </option>
              ))}
              {context.project_id && !available.some((p) => p.id === context.project_id) && (
                <option disabled value={context.project_id}>
                  {context.project_id}
                </option>
              )}
            </select>
          </label>
        )}
        <label className="field">
          {t('type')}
          <select
            className="control"
            value={context.type_id ?? ''}
            onChange={(e) => update({ ...context, type_id: e.target.value || null })}
          >
            <option value="">{t('anyType')}</option>
            {types.map((type) => (
              <option key={type.id} value={type.id}>
                {label(type)}
              </option>
            ))}
            {context.type_id && !types.some((type) => type.id === context.type_id) && (
              <option disabled value={context.type_id}>
                {context.type_id}
              </option>
            )}
          </select>
        </label>
        <DefaultValue {...props} project={local} />
      </div>
      {!project && <More list={projects} />}
      <div className="rules-row field-hint">
        <span>{t('screen')}</span>
        <span>{t('position')}</span>
        <span>{t('required')}</span>
      </div>
      {operations.map((operation) => {
        const active = screens.find((s) => s.operation === operation)
        const others = screens.filter((s) => s.operation !== operation)
        const set = (patch: { position?: number; required?: boolean }) =>
          update({
            ...context,
            screens: [...others, { operation, position: 10, required: false, ...active, ...patch }],
          })
        return (
          <div className="rules-row" key={operation}>
            <label className="check">
              <input
                type="checkbox"
                checked={!!active}
                disabled={screens.length === 1 && !!active}
                onChange={(e) => (e.target.checked ? set({}) : update({ ...context, screens: others }))}
              />
              {t(operation)}
            </label>
            <input
              aria-label={t('position') + ' · ' + t(operation)}
              className="control"
              type="number"
              min={0}
              max={10000}
              disabled={!active}
              value={active?.position ?? ''}
              onChange={(e) => set({ position: Number(e.target.value) })}
            />
            {operation !== 'VIEW' && (
              <input
                type="checkbox"
                aria-label={t(`require${operation}` as const)}
                checked={!!active?.required}
                disabled={!active}
                onChange={(e) => set({ required: e.target.checked })}
              />
            )}
          </div>
        )
      })}
      {remove && (
        <button type="button" className="button plain" onClick={remove}>
          {t('removeScope')}
        </button>
      )}
    </fieldset>
  )
}
