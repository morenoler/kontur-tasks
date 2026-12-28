import { DayStamp, DateSpan } from './DayStamp'
import { useState } from 'react'
import type { Plan } from '../../../packages/contracts/src/plans.js'
import { usePages } from './work-context'
import { More, Problem } from './ui'
import { useText, useLocale } from './locale'
import { usePlan } from './plan-data'
import { capacityRatio } from './plan-model'
import { planText } from './plan-text'
import { NamedIssue, PlanWarnings, Proposal, PlanAmount } from './PlanShared'
import { LoadValue } from './PlanProgram'

function pairs<T>(left: T[], right: T[], key: (item: T) => string) {
  const prev = new Map(left.map((item) => [key(item), item]))
  const next = new Map(right.map((item) => [key(item), item]))
  return [...new Set([...prev.keys(), ...next.keys()])].map((id) => ({
    id,
    prev: prev.get(id),
    next: next.get(id),
  }))
}
export function PlanCompare({ compare, select }: { compare: string; select: (id: string) => void }) {
  const { scenario, plan, options, teams, users } = usePlan()
  const { comparison } = scenario
  const t = useText(planText)
  const { locale } = useLocale()
  const [limit, more] = useState(75)
  const plans = usePages<Plan>('/plans')
  const sources = [plan, ...(plans.isError ? [] : plans.items.filter((item) => item.id !== plan.id))]
  const choices = sources.flatMap((item) =>
    item.scenarios.filter((row) => row.id !== scenario.id).map((row) => ({ ...row, plan: item })),
  )
  const other = choices.find((row) => row.id === compare)
  const groups = comparison
    ? pairs(
        comparison.loads_before,
        scenario.loads,
        (l) => l.team_id + '/' + l.period_start + '/' + l.period_end,
      )
    : []
  const staff = comparison
    ? pairs(comparison.people_before, scenario.people, (p) => p.user_id + '/' + p.week_start)
    : []
  const head = (label: string) => (
    <thead>
      <tr>
        <th scope="col">{label}</th>
        <th scope="col">
          {t('before')} · {other && other.plan.id !== plan.id ? other.plan.name + ' / ' : ''}
          {other?.name}
        </th>
        <th scope="col">
          {t('after')} · {scenario.name}
        </th>
      </tr>
    </thead>
  )
  return (
    <>
      <p className="small muted">{t(choices.length ? 'compareHint' : 'noVariants')}</p>
      {!!choices.length && (
        <label className="field">
          {t('compareTo')}
          <select className="control" value={compare} onChange={(e) => select(e.target.value)}>
            <option value="">{t('choose')}</option>
            {sources.map((item) => (
              <optgroup key={item.id} label={item.name}>
                {choices
                  .filter((row) => row.plan.id === item.id)
                  .map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
      )}
      {plans.isError && <Problem reason={plans.error} retry={() => void plans.refetch()} />}
      <More list={plans} />
      {comparison && other && (
        <>
          <h2>
            {t('differences')} · {comparison.changes.length}
          </h2>
          {!comparison.changes.length ? (
            <p>{t('same')}</p>
          ) : (
            <div
              className="plan-scroll plan-differences"
              tabIndex={0}
              role="region"
              aria-label={t('differences')}
            >
              <table>
                {head(t('level0'))}
                <tbody>
                  {comparison.changes.slice(0, limit).map((row) => (
                    <tr key={row.issue_id}>
                      <th scope="row">
                        <NamedIssue value={row} />
                      </th>
                      <td>
                        <Proposal value={row.before} />
                      </td>
                      <td>
                        <Proposal value={row.after} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {options.teams_enabled && !!groups.length && (
            <>
              <h2>{t('compareLoad')}</h2>
              <div className="plan-scroll" tabIndex={0} role="region" aria-label={t('compareLoad')}>
                <table>
                  {head(t('TEAM'))}
                  <tbody>
                    {groups.slice(0, limit).map(({ id, prev, next }) => {
                      const period = (next ?? prev)!
                      return (
                        <tr key={id}>
                          <th scope="row">
                            {teams.get(period.team_id)}
                            <small>
                              <DateSpan start={period.period_start} end={period.period_end} />
                            </small>
                          </th>
                          <td>{prev ? <LoadValue load={prev} /> : <>—</>}</td>
                          <td>{next ? <LoadValue load={next} /> : <>—</>}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {!!staff.length && (
            <>
              <h2>{t('comparePeople')}</h2>
              <div className="plan-scroll" tabIndex={0} role="region" aria-label={t('comparePeople')}>
                <table>
                  {head(t('person'))}
                  <tbody>
                    {staff.slice(0, limit).map(({ id, prev, next }) => {
                      const item = (next ?? prev)!
                      return (
                        <tr key={id}>
                          <th scope="row">
                            {users.get(item.user_id)}
                            <small>
                              <DayStamp day={item.week_start} />
                            </small>
                          </th>
                          {[prev, next].map((p, index) => (
                            <td key={index}>
                              {p ? (
                                <>
                                  <PlanAmount seconds={p.seconds} /> · {capacityRatio(p.ratio, locale)}
                                </>
                              ) : (
                                <>—</>
                              )}
                            </td>
                          ))}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {Math.max(comparison.changes.length, groups.length, staff.length) > limit && (
            <button type="button" className="button" onClick={() => more(limit + 75)}>
              {t('show')}
            </button>
          )}
          <div className="plan-fields">
            <section className="plan-card">
              <h2>
                {t('newRisks')} · {comparison.risks_added.length}
              </h2>
              <PlanWarnings items={comparison.risks_added} />
            </section>
            <section className="plan-card">
              <h2>
                {t('resolved')} · {comparison.risks_removed.length}
              </h2>
              <PlanWarnings items={comparison.risks_removed} />
            </section>
          </div>
        </>
      )}
    </>
  )
}
