import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { ApprovalRule } from '../../../packages/contracts/src/approvals.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { WorkflowArc } from '../../../packages/contracts/src/workflows.js'
import { useText } from './locale'
import { useFeature } from './features'
import { useServiceQuery } from './service-common'
import { Problem } from './ui'
import { useSite } from './work-context'
import { useCatalogLabel } from './project-context'
import { approvalText } from './approval-text'
import type { ViewProps } from './WorkflowStates'

type Outcome = ApprovalRule['approve']
export default function WorkflowApprovals({
  view,
  project,
  data,
  change,
}: ViewProps & { project: ProjectDetail }) {
  const t = useText(approvalText)
  const { session } = useSite()
  const label = useCatalogLabel()
  const { graph } = data
  const [target, pick] = useState('')
  const outgoing = (id: string) => graph.transitions.filter((tr) => tr.from_status_id === id)
  const available = graph.states.filter((s) => !s.approval && outgoing(s.status_id).length >= 2)
  const current = available.find((s) => s.status_id === target) ?? available[0]
  const status = (id: string) => {
    const value = view.statuses.find((s) => s.id === id)
    return value ? label(value) : id
  }
  const service = useFeature('SERVICE')
  const customers = useServiceQuery<{ data: { id: string; name: string }[] }>(
    '/service/projects/' + project.id + '/voters',
    service &&
      project.kind === 'SERVICE' &&
      project.members.some((m) => m.id === session.user.id && m.role === 'project_admin'),
  )
  const internal = project.members.filter((m) => m.role !== 'guest')
  const members = [
    ...internal,
    ...(customers.isSuccess
      ? customers.data.data.filter((person) => !internal.some((m) => m.id === person.id))
      : []),
  ]
  const update = (id: string, approval?: ApprovalRule) =>
    change?.({
      ...data,
      graph: { ...graph, states: graph.states.map((s) => (s.status_id === id ? { ...s, approval } : s)) },
    })
  function add() {
    if (!current) return
    const arcs = outgoing(current.status_id)
    const approve = arcs.find((a) => a.form.resolution_id?.required) ?? arcs[0]!
    const reject = arcs.find((a) => a !== approve)!
    const initial = members.find((m) => m.id === session.user.id)
    update(current.status_id, {
      policy: 'ALL',
      voters: initial ? [initial.id] : [],
      approve: { code: approve.code },
      reject: { code: reject.code },
      cancel: [],
    })
  }
  return (
    <div className="wf-block">
      {customers.isError && <Problem reason={customers.error} retry={() => void customers.refetch()} />}
      {change && (
        <div className="wf-line">
          <p className="small muted">{t('any')}</p>
          {current && (
            <div className="wf-controls">
              <select
                className="control"
                aria-label={t('status')}
                value={current.status_id}
                onChange={(e) => pick(e.target.value)}
              >
                {available.map((s) => (
                  <option key={s.status_id} value={s.status_id}>
                    {status(s.status_id)}
                  </option>
                ))}
              </select>
              <button className="button compact" type="button" onClick={add}>
                <Plus size={15} aria-hidden />
                {t('add')}
              </button>
            </div>
          )}
        </div>
      )}
      {graph.states.map(({ status_id, approval: r }) => {
        if (!r) return null
        const arcs = outgoing(status_id)
        const set = (patch: Partial<ApprovalRule>) => update(status_id, { ...r, ...patch })
        const voters = [
          ...members,
          ...r.voters
            .filter((id) => !members.some((m) => m.id === id))
            .map((id) => ({ id, name: t('inactive') })),
        ]
        const extra = arcs.filter((a) => a.code !== r.approve.code && a.code !== r.reject.code)
        const cancel = extra.filter((a) => r.cancel.includes(a.code)).map((a) => a.code)
        const toggle = (id: string, on: boolean) => {
          const next = on ? [...r.voters, id] : r.voters.filter((v) => v !== id)
          set({
            voters: next,
            quorum: r.policy === 'ALL' ? undefined : Math.max(1, Math.min(next.length, r.quorum ?? 1)),
          })
        }
        function outcome(key: 'approve' | 'reject', value: Outcome, other: Outcome, arcs: WorkflowArc[]) {
          const target = arcs.find((a) => a.code === value.code)
          const select = (code: string) => {
            const old = key === 'approve' ? 'reject' : 'approve'
            const next = { [key]: { code }, ...(code === other.code && { [old]: value }) }
            set({ ...next, cancel: cancel.filter((c) => c !== code) })
          }
          return (
            <div className="wf-block">
              <label className="field">
                {t(key)}
                <select
                  className="control"
                  aria-label={t(key)}
                  value={value.code}
                  onChange={(e) => select(e.target.value)}
                >
                  {!target && <option value={value.code}>{t('missing')}</option>}
                  {arcs.map((arc, i) => (
                    <option key={i} value={arc.code}>
                      {label(arc)} → {status(arc.to_status_id)}
                    </option>
                  ))}
                </select>
              </label>
              {(target?.form.resolution_id?.required || value.resolution_id) && (
                <label className="field">
                  {t(key === 'approve' ? 'approveResolution' : 'rejectResolution')}
                  <select
                    className="control"
                    value={value.resolution_id ?? ''}
                    onChange={(e) =>
                      set({ [key]: { code: value.code, resolution_id: e.target.value || undefined } })
                    }
                  >
                    <option value="">{t('choose')}</option>
                    {project.resolutions.map((res) => (
                      <option key={res.id} value={res.id}>
                        {label(res)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )
        }
        return (
          <fieldset className="wf-rule wf-approval" key={status_id} disabled={!change}>
            <legend>{status(status_id)}</legend>
            <div className="wf-line">
              <strong>
                {t('voters')} · {r.voters.length}
              </strong>
              {change && (
                <button type="button" className="button compact plain" onClick={() => update(status_id)}>
                  <Trash2 size={15} aria-hidden />
                  {t('remove')}
                </button>
              )}
            </div>
            <div className="wf-voters">
              {voters.map((m) => (
                <label className="check" key={m.id}>
                  <input
                    type="checkbox"
                    aria-label={t('voter') + ' ' + m.name}
                    checked={r.voters.includes(m.id)}
                    disabled={!r.voters.includes(m.id) && r.voters.length >= 100}
                    onChange={(e) => toggle(m.id, e.target.checked)}
                  />
                  {m.name}
                </label>
              ))}
            </div>
            {!r.voters.length && (
              <p className="field-error" role="alert">
                {t('chooseVoters')}
              </p>
            )}
            <div className="wf-pair">
              <label className="field">
                {t('policy')}
                <select
                  className="control"
                  value={r.policy}
                  onChange={(e) =>
                    set(
                      e.target.value === 'ALL'
                        ? { policy: 'ALL', quorum: undefined }
                        : { policy: 'QUORUM', quorum: Math.floor(r.voters.length / 2) + 1 },
                    )
                  }
                >
                  <option value="ALL">{t('ALL')}</option>
                  <option value="QUORUM">{t('QUORUM')}</option>
                </select>
              </label>
              {r.policy === 'QUORUM' && (
                <label className="field">
                  {t('quorum')}
                  <select
                    className="control"
                    value={r.quorum}
                    onChange={(e) => set({ quorum: Number(e.target.value) })}
                  >
                    {r.voters.map((id, i) => (
                      <option key={id} value={i + 1}>
                        {i + 1} {t('of')} {r.voters.length}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <p className="small muted">
              {r.policy === 'ALL' && t('everyone') + ' '}
              {t('rejectInfo')}
            </p>
            <div className="wf-pair">
              {outcome('approve', r.approve, r.reject, arcs)}
              {outcome('reject', r.reject, r.approve, arcs)}
            </div>
            {extra.length > 0 && (
              <>
                <h4>{t('cancellations')}</h4>
                <p className="small muted">{t('confirmCancel')}</p>
                {extra.map((arc, i) => (
                  <label key={i} className="check">
                    <input
                      type="checkbox"
                      checked={cancel.includes(arc.code)}
                      onChange={(e) =>
                        set({
                          cancel: e.target.checked
                            ? [...cancel, arc.code]
                            : cancel.filter((c) => c !== arc.code),
                        })
                      }
                    />
                    {label(arc)} → {status(arc.to_status_id)}
                  </label>
                ))}
              </>
            )}
          </fieldset>
        )
      })}
    </div>
  )
}
