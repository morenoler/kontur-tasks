import { useMutation } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { ApplyPreview, ApplyResult, Scenario } from '../../../packages/contracts/src/plans.js'
import { useText } from './locale'
import { dependencyCycle, selectChanges, publicationProblems } from './plan-model'
import { usePlan, usePlanRefresh } from './plan-data'
import { planText } from './plan-text'
import { PlanForm, Dates } from './PlanShared'
import { useCommand, useInvalidate, useSite } from './work-context'
import { ApplyConflicts, ApplyReview, PublishValues } from './PlanApplyReview'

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
  const { plan, scenario, visible } = usePlan()
  const [before] = useState(scenario)
  const [query, filter] = useState('')
  const [limit, more] = useState(50)
  const [ids, set] = useState<string[]>([])
  const [accepted, toggle] = useState(false)
  const { notify, api } = useSite()
  const [only, restrict] = useState(false)
  const checkButton = useRef<HTMLButtonElement>(null)
  const check = useMutation({
    mutationFn: (issue_ids: string[]) =>
      api.request<ApplyPreview>('/scenarios/' + before.id + '/apply/preview', {
        method: 'POST',
        version: before.version,
        body: { issue_ids },
      }),
  })
  const invalidate = useInvalidate()
  const save = useCommand<ApplyResult>(async (result) => {
    await invalidate('/plans', '/scenarios', '/projects', '/issues', '/boards', '/search', '/home', '/audit')
    close()
    notify(t('applied') + ' · ' + result.applied.length)
  })
  const eligible = before.issues.filter((item) => item.can_apply && !item.stale)
  const selected = new Set(ids)
  const rows = eligible.filter(
    (item) =>
      (!only || selected.has(item.issue_id)) &&
      (item.key + ' ' + item.summary).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const selection = selectChanges(before.issues, ids)
  const busy = check.isPending || save.isPending
  const error = check.error ?? save.error
  const problems = publicationProblems(error, visible)
  const cycle = dependencyCycle(error, visible)
  const blocked = busy || check.isError || !!problems.length || !!cycle.length
  function choose(items: string[]) {
    check.reset()
    save.reset()
    toggle(false)
    set(items)
    if (!items.length) restrict(false)
  }
  const details =
    problems.length || cycle.length ? (
      <ApplyConflicts
        problems={problems}
        cycle={cycle}
        remaining={
          new Set(eligible.filter((item) => !selected.has(item.issue_id)).map((item) => item.issue_id))
        }
        add={(id) => {
          choose([...ids, id])
          checkButton.current?.focus()
        }}
      />
    ) : undefined
  return (
    <PlanForm
      title={t('apply')}
      close={close}
      ready={accepted && selection.length > 0 && !blocked}
      save={{ isPending: busy, error, details }}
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
          <p>
            <strong>
              {plan.name} / {before.name}
            </strong>{' '}
            · {t('revision')} {before.version}
          </p>
          <p>{t('applyHint')}</p>
          <div className="plan-line">
            <RowSearch value={query} change={filter} />
            <button
              type="button"
              className="button compact"
              aria-pressed={only}
              disabled={!selection.length}
              onClick={() => restrict(!only)}
            >
              {t('onlySelected')}
            </button>
          </div>
          {!rows.length && (
            <div className="plan-actions">
              <p>{t('scopeNone')}</p>
              <button
                type="button"
                className="button compact"
                onClick={() => {
                  filter('')
                  restrict(false)
                }}
              >
                {t('scopeReset')}
              </button>
            </div>
          )}
          <div className="plan-options">
            {rows.slice(0, limit).map((item) => (
              <section key={item.issue_id} className="plan-candidate">
                <label className="plan-check">
                  <input
                    type="checkbox"
                    aria-label={t('select') + ' · ' + item.key}
                    disabled={busy}
                    checked={selected.has(item.issue_id)}
                    onChange={(e) => {
                      if (only && !e.currentTarget.checked && ids.length > 1) {
                        const row = e.currentTarget.closest('section')
                        const next =
                          row?.nextElementSibling?.querySelector('input') ??
                          row?.previousElementSibling?.querySelector('input') ??
                          checkButton.current
                        next?.focus()
                      }
                      choose(
                        e.currentTarget.checked
                          ? [...ids, item.issue_id]
                          : ids.filter((id) => id !== item.issue_id),
                      )
                    }}
                  />
                  <b>
                    {item.key} · {item.summary}
                  </b>
                </label>
                <div className="plan-fields">
                  <div>
                    <small>{t('current')}</small>
                    <PublishValues item={item} before />
                  </div>
                  <div>
                    <small>{t('proposed')}</small>
                    <PublishValues item={item} />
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
          <div className="plan-actions">
            <span className="muted small">
              {t('selected')} · {selection.length} / {eligible.length}
            </span>
            <button
              type="button"
              ref={checkButton}
              className="button"
              disabled={!selection.length || busy}
              onClick={() => {
                save.reset()
                toggle(false)
                check.mutate(selection)
              }}
            >
              {t('checkSelection')}
            </button>
            {!!selection.length && (
              <button type="button" className="button compact" disabled={busy} onClick={() => choose([])}>
                {t('clearSelection')}
              </button>
            )}
          </div>
          {check.data && !error && <ApplyReview result={check.data} />}

          <label className="plan-check">
            <input
              type="checkbox"
              disabled={!selection.length || blocked}
              checked={accepted && !blocked}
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
