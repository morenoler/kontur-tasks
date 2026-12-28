import { useState } from 'react'
import type { ApplyResult, Scenario } from '../../../packages/contracts/src/plans.js'
import { useText } from './locale'
import { dependencyCycle, selectChanges } from './plan-model'
import { usePlan, usePlanRefresh } from './plan-data'
import { planText } from './plan-text'
import { PlanForm, Proposal, Dates } from './PlanShared'
import { useCommand, useInvalidate, useSite } from './work-context'

function RowSearch({ value, change }: { value: string; change: (text: string) => void }) {
  const t = useText(planText)
  return (
    <input
      type="search"
      className="control"
      aria-label={t('search')}
      placeholder={t('search')}
      value={value}
      onChange={(e) => change(e.target.value)}
    />
  )
}
export function ScheduleForm({ close }: { close: () => void }) {
  const t = useText(planText)
  const { scenario, visible } = usePlan()
  const [before] = useState(scenario)
  const [query, filter] = useState('')
  const [limit, more] = useState(100)
  const [locked, set] = useState<string[]>([])
  const { notify } = useSite()
  const refresh = usePlanRefresh()
  const save = useCommand<Scenario>(async (next) => {
    await refresh()
    close()
    notify(t('scheduled') + ' · ' + t('skipped') + ' ' + next.skipped.length)
  })
  const available = before.issues.filter((row) => row.included && row.level >= 0 && !row.done)
  const rows = available.filter((item) =>
    (item.key + ' ' + item.summary).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const cycle = dependencyCycle(save.error, visible)
  return (
    <PlanForm
      title={t('schedule')}
      close={close}
      ready={true}
      save={save}
      button={t('calculate')}
      size="wide"
      submit={() =>
        save.mutate({
          path: '/scenarios/' + before.id + '/schedule',
          options: { method: 'POST', version: before.version, body: { locked_issue_ids: locked } },
        })
      }
    >
      <p>{t('scheduleHint')}</p>
      <fieldset>
        <legend>
          {t('locked')} · {locked.length}
        </legend>
        <RowSearch value={query} change={filter} />
        <div className="plan-options">
          {rows.slice(0, limit).map((item) => (
            <label className="plan-check" key={item.issue_id}>
              <input
                type="checkbox"
                checked={locked.includes(item.issue_id)}
                onChange={(e) =>
                  set(
                    e.target.checked
                      ? [...locked, item.issue_id]
                      : locked.filter((id) => id !== item.issue_id),
                  )
                }
              />
              <span>
                {item.key} · {item.summary}
                <small>
                  <Dates value={item} />
                </small>
              </span>
            </label>
          ))}
          {rows.length > limit && (
            <button type="button" className="button" onClick={() => more(limit + 100)}>
              {t('show')}
            </button>
          )}
        </div>
      </fieldset>
      {!!cycle.length && (
        <div className="note warning plan-cycle">
          <strong>{t('cycle')}</strong>
          <p>{cycle.map((item) => item.key).join(' → ')}</p>
        </div>
      )}
    </PlanForm>
  )
}

export function ApplyForm({ close }: { close: () => void }) {
  const t = useText(planText)
  const { scenario } = usePlan()
  const [before] = useState(scenario)
  const [query, filter] = useState('')
  const [limit, more] = useState(50)
  const [ids, set] = useState<string[]>([])
  const [accepted, toggle] = useState(false)
  const { notify } = useSite()
  const invalidate = useInvalidate()
  const save = useCommand<ApplyResult>(async (result) => {
    await invalidate('/plans', '/scenarios', '/projects', '/issues', '/boards', '/search', '/home', '/audit')
    close()
    notify(t('applied') + ' · ' + result.applied.length)
  })
  const eligible = before.issues.filter((item) => item.can_apply && !item.stale)
  const rows = eligible.filter((item) =>
    (item.key + ' ' + item.summary).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const selection = selectChanges(before.issues, ids)
  return (
    <PlanForm
      title={t('apply')}
      close={close}
      ready={accepted && selection.length > 0}
      save={save}
      button={t('confirmApply')}
      size="wide"
      submit={() =>
        save.mutate({
          path: '/scenarios/' + before.id + '/apply',
          options: { method: 'POST', version: before.version, body: { issue_ids: selection } },
        })
      }
    >
      {eligible.length ? (
        <>
          <p>{t('applyHint')}</p>
          <RowSearch value={query} change={filter} />
          <div className="plan-options">
            {rows.slice(0, limit).map((item) => (
              <section key={item.issue_id} className="plan-candidate">
                <label className="plan-check">
                  <input
                    type="checkbox"
                    aria-label={t('select') + ' · ' + item.key}
                    checked={ids.includes(item.issue_id)}
                    onChange={(e) => {
                      set(
                        e.target.checked ? [...ids, item.issue_id] : ids.filter((id) => id !== item.issue_id),
                      )
                      toggle(false)
                    }}
                  />
                  <b>
                    {item.key} · {item.summary}
                  </b>
                </label>
                <div className="plan-fields">
                  <div>
                    <small>{t('current')}</small>
                    <Proposal value={item.current_values} />
                  </div>
                  <div>
                    <small>{t('proposed')}</small>
                    <Proposal value={item} />
                  </div>
                </div>
              </section>
            ))}
            {rows.length > limit && (
              <button type="button" className="button" onClick={() => more(limit + 50)}>
                {t('show')}
              </button>
            )}
          </div>
          <p className="muted small">
            {t('selected')} · {selection.length} / {eligible.length}
          </p>
          <label className="plan-check">
            <input
              type="checkbox"
              disabled={!selection.length}
              checked={accepted}
              onChange={(e) => toggle(e.target.checked)}
            />
            {t('accepted')}
          </label>
        </>
      ) : (
        <p>{t('noApply')}</p>
      )}
    </PlanForm>
  )
}
