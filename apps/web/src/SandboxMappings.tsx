import type { SandboxPackage, SandboxOptions } from '../../../packages/contracts/src/sandbox.js'
import { useText } from './locale'
import { actionLabels, policyText } from './policy-text'
import { useCatalogLabel } from './project-context'
import { projectText } from './project-text'
import { needsResolution, type Mapping, type Role, type Replacement } from './sandbox-model'
import { sandboxText } from './sandbox-text'
import { workflowText } from './workflow-text'

export function PackageInfo({ data }: { data: SandboxPackage }) {
  const t = useText(sandboxText)
  const p = useText(projectText)
  const action = useText(actionLabels)
  const effect = useText(policyText)
  return (
    <section className="sandbox-summary">
      <h2>
        {t('source')} · {t(data.source_sandbox ? 'sandbox' : 'instance')} · {data.source_channel}
      </h2>
      <p>
        {t('start')} · {p(data.navigation.start_view)}
      </p>
      <p>
        {t('navigation')} · {data.navigation.tabs.map((v) => p(v)).join(' → ')}
      </p>
      <details>
        <summary>
          {t('transitions')} · {data.workflow.transitions.length}
        </summary>
        <ul>
          {data.workflow.transitions.map((arc, i) => (
            <li key={i}>
              <code>{arc.code}</code> · {arc.from} → {arc.to}
              {(arc.actions.length > 0 || arc.conditions.length > 0 || arc.resolution_required) && (
                <pre>
                  {JSON.stringify(
                    {
                      conditions: arc.conditions,
                      actions: arc.actions,
                      resolution_required: arc.resolution_required,
                    },
                    null,
                    2,
                  )}
                </pre>
              )}
            </li>
          ))}
        </ul>
      </details>
      <details>
        <summary>
          {t('grants')} · {data.grants.length}
        </summary>
        <ul>
          {data.grants.map((g, i) => (
            <li key={i}>
              {p(g.role)} · {action(g.action)} · {effect(g.effect)}
            </li>
          ))}
        </ul>
      </details>
      <p className="small muted">
        {t('exclusions')} · {data.exclusions.map((key) => t(key)).join(', ')}
      </p>
    </section>
  )
}

type Props = {
  data: SandboxPackage
  options: SandboxOptions
  form: Mapping
  update: (value: Mapping) => void
}
export function SandboxMappings({ data, options, form, update }: Props) {
  const t = useText(sandboxText)
  const p = useText(projectText)
  const w = useText(workflowText)
  const name = useCatalogLabel()
  return (
    <>
      <h2>{t('options')}</h2>
      <p className="muted small">{t('hint')}</p>
      <div className="sandbox-pairs">
        <fieldset>
          <legend>{t('statuses')}</legend>
          {data.workflow.states.map(({ code, initial, column }, i) => (
            <label className="field" key={i}>
              <span>
                {code} · {w(column)}
                {initial ? ' · ' + w('initial') : ''}
              </span>
              <select
                className="control"
                required
                aria-label={t('status') + ' · ' + code}
                value={form.statuses[code] ?? ''}
                onChange={(e) =>
                  update({
                    ...form,
                    statuses: { ...form.statuses, [code]: e.target.value },
                    replacements: [],
                  })
                }
              >
                <option value="">{t('pick')}</option>
                {options.statuses.map((item) => (
                  <option key={item.id} value={item.id}>
                    {name(item)} · {item.code}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </fieldset>
        {!!data.roles.length && (
          <fieldset>
            <legend>{t('roles')}</legend>
            {data.roles.map((role, i) => (
              <label key={i} className="field">
                {p(role)}
                <select
                  value={form.roles[role] ?? ''}
                  className="control"
                  required
                  aria-label={t('role') + ' · ' + p(role)}
                  onChange={(e) =>
                    update({ ...form, roles: { ...form.roles, [role]: e.target.value as Role | '' } })
                  }
                >
                  <option value="">{t('pick')}</option>
                  {options.roles.map((r) => (
                    <option key={r} value={r}>
                      {p(r)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </fieldset>
        )}
      </div>
      {form.replacements.length > 0 && <Replacements form={form} options={options} update={update} />}
    </>
  )
}
function Replacements({ options, form, update }: Omit<Props, 'data'>) {
  const t = useText(sandboxText)
  const name = useCatalogLabel()
  const selected = Object.values(form.statuses)
  function change(next: Replacement) {
    update({
      ...form,
      replacements: form.replacements.map((item) =>
        item.from_status_id === next.from_status_id ? next : item,
      ),
    })
  }
  return (
    <fieldset>
      <legend>{t('replacements')}</legend>
      <p className="muted small">{t('replaceHint')}</p>
      {form.replacements.map(({ from_status_id, to_status_id, resolution_id }) => {
        const previous = options.statuses.find((item) => item.id === from_status_id)
        return (
          <div key={from_status_id} className="sandbox-pairs">
            <label className="field">
              {previous ? name(previous) : from_status_id} → {t('replace')}
              <select
                required
                className="control"
                value={to_status_id}
                onChange={(e) => change({ from_status_id, to_status_id: e.target.value })}
              >
                <option value="">{t('pick')}</option>
                {options.statuses
                  .filter((item) => selected.includes(item.id))
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {name(item)}
                    </option>
                  ))}
              </select>
            </label>
            {needsResolution(options, from_status_id, to_status_id) && (
              <label className="field">
                {t('resolution')}
                <select
                  className="control"
                  required
                  value={resolution_id ?? ''}
                  onChange={(e) => change({ from_status_id, to_status_id, resolution_id: e.target.value })}
                >
                  <option value="">{t('pick')}</option>
                  {options.resolutions.map((r) => (
                    <option key={r.id} value={r.id}>
                      {name(r)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )
      })}
    </fieldset>
  )
}
