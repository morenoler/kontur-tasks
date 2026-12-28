import { useState } from 'react'
import { DayStamp } from './DayStamp'
import { useText, useLocale } from './locale'
import { usePlan } from './plan-data'
import { PlanAmount } from './PlanShared'
import { planText } from './plan-text'
import { capacityRatio } from './plan-model'
import { baseWeekSeconds } from '../../../packages/contracts/src/plan-options.js'
import type { AllocationReview as Review } from './allocation-review'

function Amount({ seconds }: { seconds: number }) {
  const t = useText(planText)
  const { locale } = useLocale()
  return seconds % 36 !== 0 ? (
    <span>
      {seconds.toLocaleString(locale)} {t('seconds')}
    </span>
  ) : (
    <PlanAmount seconds={seconds} />
  )
}
type Changes = Review['affected'][number]['added']
function Entries({ rows, action }: { rows: Changes; action: 'rowsAdd' | 'rowsRemove' }) {
  const { issues } = usePlan()
  const t = useText(planText)
  const { locale } = useLocale()
  const [limit, show] = useState(12)
  if (!rows.length) return null
  return (
    <div>
      <strong className="small">{t(action)}</strong>
      <ul>
        {rows.slice(0, limit).map(({ allocation: row, count }, i) => {
          const item = row.issue_id ? issues.get(row.issue_id) : undefined
          return (
            <li key={i}>
              {t(row.kind)}
              {item && ' · ' + item.key + ' · ' + item.summary} ·{' '}
              {count > 1 && count.toLocaleString(locale) + ' × '}
              <Amount seconds={row.seconds} />
            </li>
          )
        })}
      </ul>
      {rows.length > limit && (
        <button className="button compact" type="button" onClick={() => show(limit + 25)}>
          {t('show')}
        </button>
      )}
    </div>
  )
}

export function AllocationReview({
  result,
  name,
  version,
}: {
  result: Review
  name: string
  version: number
}) {
  const t = useText(planText)
  const { locale } = useLocale()
  const { plan, users } = usePlan()
  const [limit, show] = useState(16)
  const title = t('changesReview')
  const { added, removed, unchanged, affected, overloads } = result
  return (
    <section className="allocation-review" aria-label={title}>
      <div>
        <h3>{title}</h3>
        <p>
          {plan.name} / {name} · {t('revision')} {version.toLocaleString(locale)}
        </p>
      </div>
      <ul className="allocation-counts">
        {(
          [
            ['rowsRemove', removed],
            ['rowsAdd', added],
            ['rowsKeep', unchanged],
          ] as const
        ).map(([label, count]) => (
          <li key={label}>
            {t(label)} · <b>{count.toLocaleString(locale)}</b>
          </li>
        ))}
      </ul>
      {!affected.length ? (
        <p>{t('noAllocationChanges')}</p>
      ) : (
        <>
          {!added && !unchanged && <p className="note warning">{t('clearAllocations')}</p>}
          <div className="plan-actions">
            <b>{t('total')}</b>
            <span>
              {t('before')} · <Amount seconds={result.before} />
            </span>
            <span>
              {t('after')} · <Amount seconds={result.after} />
            </span>
          </div>
          <p className="small plan-actions">
            <span>
              {t('weeksAffected')} · {affected.length.toLocaleString(locale)}
            </span>
            <span>
              {t('weeksOver')} · {overloads.toLocaleString(locale)}
            </span>
          </p>
          {affected.slice(0, limit).map((week) => (
            <div key={week.id} className="allocation-week">
              <div className="plan-actions">
                <strong>
                  {users.get(week.user_id) ?? '—'} · <DayStamp day={week.week_start} />
                </strong>
                {week.overload && <span className="plan-flag">{t('PERSON_OVERLOAD')}</span>}
              </div>
              <div className="allocation-comparison">
                {(['before', 'after'] as const).map((side) => (
                  <div key={side}>
                    <span className="muted small">{t(side)}</span>
                    <p>
                      <Amount seconds={week[side]} /> · {capacityRatio(week[side] / baseWeekSeconds, locale)}
                    </p>
                    {side === 'before' ? (
                      <Entries action="rowsRemove" rows={week.removed} />
                    ) : (
                      <Entries action="rowsAdd" rows={week.added} />
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
          {affected.length > limit && (
            <button type="button" className="button compact" onClick={() => show(limit + 16)}>
              {t('show')}
            </button>
          )}
        </>
      )}
    </section>
  )
}
