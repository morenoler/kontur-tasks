import { DateSpan } from './DayStamp'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { Plan, PlanOptions, PlanIssue, Scenario } from '../../../packages/contracts/src/plans.js'
import type { Increment, PortfolioReceipt } from '../../../packages/contracts/src/portfolio-model.js'
import { Loading } from './frame'
import { useText } from './locale'
import { portfolioText } from './portfolio-text'
import { periods, periodPath, PortfolioActions } from './PortfolioFields'
import { InputField, SelectField, toggled, useServiceQuery } from './service-common'
import { Dialog, More, Problem } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'

type Choices = {
  issues: PlanIssue[]
  teams: Map<string, string>
  selected: string[]
  set: (value: string[]) => void
  start: string
  end: string
}
function ScopeFields({ issues, teams, selected, set, start, end }: Choices) {
  const t = useText(portfolioText)
  const eligible = issues.filter((row) => row.team_id && teams.has(row.team_id)).map((row) => row.issue_id)
  return (
    <fieldset className="svc-group">
      <legend>{t('scope')}</legend>
      {eligible.length ? (
        <div className="svc-between">
          <span aria-live="polite">
            {t('selected')} · {selected.length} / 500
          </span>
          <div className="svc-actions">
            {eligible.length <= 500 && (
              <button type="button" className="button compact" onClick={() => set(eligible)}>
                {t('selectAll')}
              </button>
            )}
            <button
              type="button"
              className="button compact"
              onClick={() => set([])}
              disabled={!selected.length}
            >
              {t('clear')}
            </button>
          </div>
        </div>
      ) : (
        <p className="note">{t('noEpics')}</p>
      )}
      <div className="pf-pick">
        {issues.map((row) => {
          const checked = selected.includes(row.issue_id)
          const team = row.team_id && teams.get(row.team_id)
          const invalid = !row.start_date || !row.due_date || row.start_date < start || row.due_date > end
          return (
            <label className="svc-check pf-check" key={row.issue_id}>
              <input
                type="checkbox"
                aria-label={row.key + ' ' + row.summary}
                checked={checked}
                disabled={!team || (!checked && selected.length >= 500)}
                onChange={() => set(toggled(selected, row.issue_id))}
              />
              <span>
                <strong>{row.key}</strong> · {row.summary}
                <small className="muted">
                  {team || t('teamRequired')} · <DateSpan start={row.start_date} end={row.due_date} />
                </small>
                {checked && invalid && <small>{t('needsDates')}</small>}
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

export default function PortfolioPeriod({
  program,
  item,
  close,
}: {
  program: string
  item?: Increment
  close: () => void
}) {
  const t = useText(portfolioText)
  const { path, notify } = useSite()
  const navigate = useNavigate()
  const refresh = useInvalidate()
  const plans = usePages<Plan>('/plans?limit=100')
  const current = useServiceQuery<Plan>('/plans/' + item?.plan_id, !!item)
  const options = useServiceQuery<PlanOptions>('/plans/options')
  const choices = plans.isError ? [] : plans.items.filter((x) => x.can_manage)
  if (current.isSuccess && current.data.can_manage && !choices.some((p) => p.id === current.data.id))
    choices.unshift(current.data)
  const [name, rename] = useState(item?.name ?? '')
  const [planId, pick] = useState(item?.plan_id ?? '')
  const [scenario_id, choose] = useState(item?.scenario_id ?? '')
  const [start_date, start] = useState(item?.start_date ?? '')
  const [end_date, end] = useState(item?.end_date ?? '')
  const [selected, set] = useState(item?.epics.map((e) => e.issue_id) ?? [])
  const plan = choices.find((p) => p.id === planId)
  const query = useServiceQuery<Scenario>('/scenarios/' + scenario_id, !!scenario_id)
  const scenario =
    query.isSuccess && query.data.plan_id === planId && query.data.can_manage ? query.data : undefined
  const teams = new Map((options.isSuccess ? options.data.teams : []).map((m) => [m.id, m.name]))
  const issues = scenario?.issues.filter((e) => e.included && e.level === 1) ?? []
  const selectedSet = new Set(selected)
  const epic_ids = issues
    .filter((e) => e.team_id && teams.has(e.team_id) && selectedSet.has(e.issue_id))
    .map((e) => e.issue_id)
  const invalid = !!(
    plan &&
    start_date &&
    end_date &&
    (start_date > end_date || start_date < plan.start_date || end_date > plan.end_date)
  )
  const ready = !!(
    name.trim() &&
    start_date &&
    end_date &&
    plan &&
    !invalid &&
    scenario &&
    !query.isFetching &&
    epic_ids.length &&
    epic_ids.length <= 500
  )
  const save = useCommand<PortfolioReceipt>(async (result) => {
    await refresh('/portfolio/')
    close()
    if (!item) navigate(path(periodPath(program, result.id)))
    notify(t('saved'))
  })
  return (
    <Dialog title={t(item ? 'editPeriod' : 'addPeriod')} size="wide" onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || !scenario || save.isPending) return
          const fields = {
            name: name.trim(),
            scenario_id,
            scenario_version: scenario.version,
            start_date,
            end_date,
            epic_ids,
          }
          save.mutate(
            item
              ? {
                  path: periods + '/' + item.id,
                  options: { method: 'PUT', version: item.version, body: fields },
                }
              : { path: periods, options: { method: 'POST', body: { ...fields, program_id: program } } },
          )
        }}
      >
        <InputField label={t('period')} focus required maxLength={160} value={name} onChange={rename} />
        <div className="svc-line pf-top">
          <SelectField
            label={t('plan')}
            required
            value={planId}
            onChange={(id) => {
              const next = choices.find((p) => p.id === id)
              pick(id)
              choose(next?.scenarios.length === 1 ? next.scenarios[0]!.id : '')
              start(next?.start_date ?? '')
              end(next?.end_date ?? '')
              set([])
            }}
          >
            <option value="">{t('choose')}</option>
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={t('scenario')}
            value={scenario_id}
            disabled={!plan}
            required
            onChange={(id) => {
              choose(id)
              set([])
            }}
          >
            <option value="">{t('choose')}</option>
            {plan?.scenarios.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </SelectField>
        </div>
        <More list={plans} />
        {plans.isError && <Problem reason={plans.error} retry={() => void plans.refetch()} />}
        {current.isError && <Problem reason={current.error} />}
        {options.isError && <Problem reason={options.error} retry={() => void options.refetch()} />}
        {plans.isSuccess && !plans.hasNextPage && !choices.length && (
          <p className="note">
            {t('noPlans')} <Link to={path('/plans')}>{t('plans')}</Link>
          </p>
        )}
        {plan && (
          <>
            <p className="small muted">
              <DateSpan start={plan.start_date} end={plan.end_date} /> · {plan.timezone}
            </p>
            <div className="svc-line">
              <InputField label={t('start')} type="date" required value={start_date} onChange={start} />
              <InputField label={t('end')} type="date" required value={end_date} onChange={end} />
            </div>
            {invalid && (
              <p className="note warning" role="alert">
                {t('outside')}
              </p>
            )}
          </>
        )}
        {scenario_id &&
          (query.isError ? (
            <Problem reason={query.error} retry={() => void query.refetch()} />
          ) : query.isPending || options.isPending ? (
            <Loading />
          ) : (
            scenario &&
            options.isSuccess && (
              <>
                <div className="svc-between">
                  <span>
                    {t('revision')} · {scenario.version}
                  </span>
                  <Link to={path('/plans/' + planId + '?scenario=' + scenario_id)}>{t('planLink')}</Link>
                </div>
                <ScopeFields
                  issues={issues}
                  teams={teams}
                  selected={epic_ids}
                  set={set}
                  start={start_date}
                  end={end_date}
                />
                {epic_ids.length !== selected.length && <p className="note warning">{t('unselected')}</p>}
              </>
            )
          ))}
        {item && <p className="small muted">{t('changed')}</p>}
        <PortfolioActions save={save} ready={ready} close={close} label={item ? t('save') : t('addPeriod')} />
      </form>
    </Dialog>
  )
}
