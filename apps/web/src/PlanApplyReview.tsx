import { useEffect, useRef, useState } from 'react'
import type { ApplyPreview, PlanIssue } from '../../../packages/contracts/src/plans.js'
import { usePlan, type IssueName } from './plan-data'
import { useLocale, useText } from './locale'
import { publicationProblems } from './plan-model'
import { planText } from './plan-text'
import { Dates } from './PlanShared'

export function PublishValues({ item, before }: { item: PlanIssue; before?: boolean }) {
  const { initiatives } = usePlan()
  const t = useText(planText)
  const value = before ? item.current_values : item
  return (
    <div className="plan-proposal">
      <Dates value={value} />
      {item.current_values.initiative_id !== item.initiative_id && (
        <span>
          {t('level2')} · {value.initiative_id ? (initiatives.get(value.initiative_id) ?? '—') : t('none')}
        </span>
      )}
    </div>
  )
}

export function ApplyReview({ result }: { result: ApplyPreview }) {
  const container = useRef<HTMLDivElement>(null)
  useEffect(() => {
    void container.current?.scrollIntoView({ block: 'nearest' })
  }, [result])
  const t = useText(planText)
  const { locale } = useLocale()
  const count = result.changes.length
  const dates = result.changes.filter((c) =>
    c.fields.some((f) => f === 'start_date' || f === 'due_date'),
  ).length
  const links = result.changes.filter((c) => c.fields.includes('initiative_id')).length
  return (
    <div ref={container} className="note plan-apply-status" role="status">
      <b>
        {t('checkedCount')} · {count.toLocaleString(locale)}
      </b>
      <div className="plan-actions">
        <span>
          {t('checkedDates')} · {dates.toLocaleString(locale)}
        </span>
        <span>
          {t('checkedParents')} · {links.toLocaleString(locale)}
        </span>
      </div>
      <small>{t('checkedHint')}</small>
    </div>
  )
}

type Problems = ReturnType<typeof publicationProblems<IssueName>>
export function ApplyConflicts({
  problems,
  cycle,
  remaining,
  add,
}: {
  problems: Problems
  cycle: IssueName[]
  remaining: Set<string>
  add: (id: string) => void
}) {
  const t = useText(planText)
  const [limit, show] = useState(10)
  const container = useRef<HTMLDivElement>(null)
  useEffect(() => {
    void container.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  if (cycle.length)
    return (
      <>
        <strong>{t('CYCLE')}</strong>
        <p>{cycle.map((item) => item.key).join(' → ')}</p>
      </>
    )
  const shown = problems.slice(0, limit)
  const suggestions = new Map<string, IssueName>()
  for (const { item, previous, code } of shown) {
    if (code === 'RECALCULATE') continue
    for (const candidate of [previous, item]) {
      if (candidate && remaining.has(candidate.issue_id)) suggestions.set(candidate.issue_id, candidate)
    }
  }
  return (
    <div ref={container} className="plan-apply-status">
      <strong>{t(problems.some((p) => p.code === 'RECALCULATE') ? 'checkStale' : 'checkConflict')}</strong>
      {problems.some((p) => p.code === 'INCOMPLETE') && <p>{t('checkIncomplete')}</p>}
      {problems.some((p) => p.previous) && <p>{t('checkOrder')}</p>}
      <ul>
        {shown.map(({ item, previous, code }, i) => (
          <li key={i}>
            {previous && (
              <>
                {previous.key} · {previous.summary} →{' '}
              </>
            )}
            {item.key} · {item.summary}
            {code !== 'RECALCULATE' && <> · {t(code)}</>}
          </li>
        ))}
      </ul>
      <div className="plan-actions">
        {[...suggestions.values()].map((row) => (
          <button
            key={row.issue_id}
            type="button"
            className="button compact"
            onClick={() => add(row.issue_id)}
          >
            {t('selectRelated')} · {row.key}
          </button>
        ))}
        {limit < problems.length && (
          <button type="button" className="button compact" onClick={() => show(limit + 20)}>
            {t('show')}
          </button>
        )}
      </div>
    </div>
  )
}
