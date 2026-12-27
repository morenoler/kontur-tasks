import { useState } from 'react'
import { ArrowRight, CheckCircle2, CircleAlert, Pencil, Plus, Trash2, X } from 'lucide-react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { SchemeView, Validation } from '../../../packages/contracts/src/workflows.js'
import { useText } from './locale'
import { useCatalogLabel } from './project-context'
import { columns, workflowText } from './workflow-text'
import { changeStates, removedStates, replacement, type State, type Changes } from './workflow-graph'

export type ViewProps = { view: SchemeView; data: Changes; change?: (next: Changes) => void }

function useStatus(view: SchemeView) {
  const label = useCatalogLabel()
  return (id: string) => {
    const match = view.statuses.find((s) => s.id === id)
    return match ? label(match) : id
  }
}

export function WorkflowStates({ view, data, change }: ViewProps) {
  const t = useText(workflowText)
  const name = useStatus(view)
  const states = data.graph.states
  const [pick, setPick] = useState('')
  const candidates = view.statuses.filter((s) => !states.some((item) => item.status_id === s.id))
  const available = candidates.find((s) => s.id === pick) ?? candidates[0]
  const update = (next: State[]) => change?.(changeStates(data, next))
  const removed = removedStates(view, data)
  return (
    <div className="wf-block">
      {change && (
        <div className="wf-line">
          <p className="small muted">{t('chooseStart')}</p>
          {available ? (
            <div className="wf-controls">
              <select
                className="control"
                aria-label={t('choose')}
                value={available.id}
                onChange={(e) => setPick(e.target.value)}
              >
                {candidates.map((s) => (
                  <option key={s.id} value={s.id}>
                    {name(s.id)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="button compact"
                onClick={() =>
                  update([
                    ...states,
                    {
                      status_id: available.id,
                      column: available.category,
                      initial: !states.length && available.category !== 'DONE',
                    },
                  ])
                }
              >
                <Plus size={15} aria-hidden />
                {t('addState')}
              </button>
            </div>
          ) : (
            <p className="small muted">{t('addStatusHint')}</p>
          )}
        </div>
      )}
      <div className="wf-lanes">
        {columns.map((column) => {
          const entries = states.filter((s) => s.column === column)
          return (
            <section className={'wf-lane wf-' + column} key={column}>
              <header>
                <span aria-hidden className="wf-dot" />
                <h4>{t(column)}</h4>
                <span className="badge">{entries.length}</span>
              </header>
              {entries.map((item) => {
                const id = item.status_id
                return (
                  <div className="wf-state" key={id}>
                    <div className="wf-line">
                      <strong>{name(id)}</strong>
                      {change && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={t('removeState') + ' ' + name(id)}
                          onClick={() => update(states.filter((s) => s !== item))}
                        >
                          <X size={16} aria-hidden />
                        </button>
                      )}
                    </div>
                    {column !== 'DONE' &&
                      (change ? (
                        <>
                          <label className="check">
                            <input
                              type="radio"
                              name="initial"
                              aria-label={t('initial') + ' ' + name(id)}
                              checked={item.initial}
                              onChange={() => update(states.map((s) => ({ ...s, initial: s === item })))}
                            />
                            {t('initial')}
                          </label>
                          <select
                            className="control"
                            aria-label={t('column') + ' ' + name(id)}
                            value={item.column}
                            onChange={(e) =>
                              update(
                                states.map((s) =>
                                  s === item ? { ...s, column: e.target.value as State['column'] } : s,
                                ),
                              )
                            }
                          >
                            {columns.slice(0, 2).map((c) => (
                              <option key={c} value={c}>
                                {t(c)}
                              </option>
                            ))}
                          </select>
                        </>
                      ) : (
                        item.initial && <span className="wf-small">{t('initial')}</span>
                      ))}
                  </div>
                )
              })}
            </section>
          )
        })}
      </div>
      {removed.length > 0 && <p className="wf-warning">{t('removedHint')}</p>}
    </div>
  )
}

export function TransitionList({
  view,
  data,
  edit,
  remove,
}: ViewProps & { edit?: (index: number) => void; remove?: (index: number) => void }) {
  const t = useText(workflowText)
  const name = useStatus(view)
  const label = useCatalogLabel()
  const { transitions, states } = data.graph
  return (
    <div className="wf-block">
      {edit && (
        <div className="wf-line">
          <p className="small muted">{states.length ? t('allRequired') : t('addStatesFirst')}</p>
          <button
            type="button"
            className="button compact"
            disabled={!states.length || transitions.length >= 500}
            onClick={() => edit(transitions.length)}
          >
            <Plus size={15} aria-hidden />
            {t('addArc')}
          </button>
        </div>
      )}
      {!transitions.length && <p className="muted">{t('noArcs')}</p>}
      <ul className="wf-arcs">
        {transitions.map((a, i) => (
          <li key={i}>
            <div>
              <strong>{label(a)}</strong>
              <div className="wf-small">{a.code}</div>
            </div>
            <div className="wf-path">
              <span>{name(a.from_status_id)}</span>
              <ArrowRight size={15} aria-hidden />
              <span>{name(a.to_status_id)}</span>
            </div>
            <div className="wf-small">
              {t('conditions')} · {a.conditions.all.length}
              <br />
              {t('actions')} · {a.actions.items.length}
            </div>
            {edit && (
              <div className="wf-icons">
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('editArc') + ' ' + label(a)}
                  onClick={() => edit(i)}
                >
                  <Pencil size={16} aria-hidden />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('removeArc') + ' ' + label(a)}
                  onClick={() => remove?.(i)}
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function Review({
  view,
  data,
  change,
  project,
  report,
}: ViewProps & { project: ProjectDetail; report?: Validation }) {
  const t = useText(workflowText)
  const name = useStatus(view)
  const label = useCatalogLabel()
  const removed = removedStates(view, data)
  const done = (id: string) => view.statuses.find((s) => s.id === id)?.category === 'DONE'
  function location(field: string) {
    const [area, position] = field.split('.')
    const i = Number(position)
    const state = data.graph.states[i],
      arc = data.graph.transitions[i],
      item = data.replacements[i]
    if (area === 'states') return state ? name(state.status_id) : t('states')
    if (area === 'transitions') return arc ? label(arc) : t('arcs')
    if (area === 'replacements' && item) return t('map') + ' ' + name(item.from_status_id)
    return field
  }
  return (
    <div className="wf-block">
      {report ? (
        <div role="status" className={report.valid ? 'wf-pass' : 'wf-warning'}>
          <strong>
            {report.valid ? <CheckCircle2 size={18} aria-hidden /> : <CircleAlert size={18} aria-hidden />}
            {t(report.valid ? 'passed' : 'errors')}
          </strong>
          {report.missing.length > 0 && <p>{t('missing')}</p>}
          {report.errors.length > 0 && (
            <ul>
              {report.errors.map(({ code, field }, i) => (
                <li key={i}>
                  {location(field)} ·{' '}
                  {Object.hasOwn(workflowText, code) ? t(code as keyof typeof workflowText) : code}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <p className="muted">{t('validateAgain')}</p>
      )}
      {report && (
        <section>
          <h3>{t('preview')}</h3>
          <div className="wf-counts">
            {report.counts.map(({ status_id, count }) => (
              <span className="badge" key={status_id}>
                {name(status_id)} · {count}
              </span>
            ))}
          </div>
          <p className="small muted">{t('visible')}</p>
        </section>
      )}
      {removed.map(({ status_id: from }) => {
        const r = data.replacements.find((s) => s.from_status_id === from)
        const target = r?.to_status_id
        return (
          <div key={from} className="wf-pair">
            <label className="field">
              <span>
                {t('map')} {name(from)}
              </span>
              <select
                className="control"
                aria-label={t('map') + ' ' + name(from)}
                value={target ?? ''}
                onChange={(e) =>
                  change?.(
                    replacement(data, from, e.target.value ? { to_status_id: e.target.value } : undefined),
                  )
                }
              >
                <option value="">{t('choose')}</option>
                {data.graph.states.map((s) => (
                  <option key={s.status_id} value={s.status_id}>
                    {name(s.status_id)}
                  </option>
                ))}
              </select>
            </label>
            {target && !done(from) && done(target) && (
              <label className="field">
                {t('chooseResolution')}
                <select
                  className="control"
                  value={r?.resolution_id ?? ''}
                  onChange={(e) =>
                    change?.(
                      replacement(data, from, {
                        to_status_id: target,
                        resolution_id: e.target.value || undefined,
                      }),
                    )
                  }
                >
                  <option value="">{t('chooseResolution')}</option>
                  {project.resolutions.map((r) => (
                    <option key={r.id} value={r.id}>
                      {label(r)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )
      })}
    </div>
  )
}
