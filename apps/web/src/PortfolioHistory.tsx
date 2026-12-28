import { DateSpan } from './DayStamp'
import { useState } from 'react'
import type { Baseline, AnswerRecord } from '../../../packages/contracts/src/portfolio-model.js'
import { Loading } from './frame'
import { useText } from './locale'
import { portfolioText } from './portfolio-text'
import { periods, portfolioInterval } from './PortfolioFields'
import { DecisionPill, EpicRows } from './PortfolioScope'
import { useServiceTime } from './service-common'
import { More, Problem } from './ui'
import { usePages } from './work-context'

function Records({ id }: { id: string }) {
  const t = useText(portfolioText)
  const time = useServiceTime()
  const bases = usePages<Baseline>(periods + '/' + id + '/baselines?limit=10', true, portfolioInterval)
  const answers = usePages<AnswerRecord>(periods + '/' + id + '/answers', true, portfolioInterval)
  return (
    <div className="svc-stack">
      <h3>{t('baselines')}</h3>
      {bases.isError ? (
        <Problem reason={bases.error} retry={() => void bases.refetch()} />
      ) : bases.isPending ? (
        <Loading />
      ) : (
        bases.items.map((row) => (
          <details key={row.id} className="pf-baseline">
            <summary>
              {t('baseline')} {row.baseline_no} · <DateSpan start={row.start_date} end={row.end_date} />
            </summary>
            <p className="muted small">
              {t('revision')} {row.scenario_version} · {time(row.created_at)} · {row.author.name}
            </p>
            <EpicRows items={row.epics} />
          </details>
        ))
      )}
      <More list={bases} />
      <h3>{t('answers')}</h3>
      {answers.isError ? (
        <Problem reason={answers.error} retry={() => void answers.refetch()} />
      ) : answers.isPending ? (
        <Loading />
      ) : answers.items.length ? (
        answers.items.map((row) => (
          <article key={row.id} className="pf-answer">
            <div className="svc-actions">
              <strong>{row.team.name}</strong>
              <DecisionPill value={row.decision} />
              <span className="muted small">
                {t('baseline')} {row.baseline_no} · {row.author.name} · {time(row.decided_at)}
              </span>
            </div>
            {row.note && <p className="pf-note">{row.note}</p>}
          </article>
        ))
      ) : (
        <p className="muted">{t('noAnswers')}</p>
      )}
      <More list={answers} />
    </div>
  )
}

export default function PortfolioHistory({ id }: { id: string }) {
  const t = useText(portfolioText)
  const [open, expand] = useState(false)
  return (
    <details className="svc-panel" onToggle={(event) => expand(event.currentTarget.open)}>
      <summary>{t('history')}</summary>
      {open && <Records id={id} />}
    </details>
  )
}
