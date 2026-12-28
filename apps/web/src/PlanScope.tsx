import { useState } from 'react'
import type { PlanComparison } from '../../../packages/contracts/src/plans.js'
import { useText } from './locale'
import { changeKind, changeKinds, scopeChanges, type ChangeKind } from './plan-model'
import { planText } from './plan-text'
import { NamedIssue, Proposal } from './PlanShared'

const batch = 75
const labels = { scopeAdded: 'issueAdded', scopeRemoved: 'issueRemoved', scopeEdited: 'issueEdited' } as const

export function PlanScope({ changes }: { changes: PlanComparison['changes'] }) {
  const t = useText(planText)
  const [filter, select] = useState<ChangeKind>('scopeAll')
  const [search, find] = useState('')
  const [limit, show] = useState(batch)
  const { rows, count } = scopeChanges(changes, filter, search)
  function update(next: ChangeKind, query: string) {
    select(next)
    find(query)
    show(batch)
  }
  return (
    <>
      <h2>
        {t('differences')} · {changes.length}
      </h2>
      {!changes.length ? (
        <p>{t('same')}</p>
      ) : (
        <>
          <div className="plan-line plan-diff-tools">
            <div className="plan-actions" role="group" aria-label={t('scopeFilter')}>
              {changeKinds.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className="button compact"
                  aria-pressed={filter === kind}
                  onClick={() => update(kind, search)}
                >
                  {t(kind)} · {count[kind]}
                </button>
              ))}
            </div>
            <input
              className="control"
              type="search"
              value={search}
              aria-label={t('scopeSearch')}
              placeholder={t('search')}
              onChange={(e) => update(filter, e.target.value)}
            />
          </div>
          <div className="plan-actions">
            <span className="muted small" role="status">
              {rows.length ? t('scopeCount') + ' · ' + rows.length : t('scopeNone')}
            </span>
            {(filter !== 'scopeAll' || search) && (
              <button type="button" className="button compact" onClick={() => update('scopeAll', '')}>
                {t('scopeReset')}
              </button>
            )}
          </div>
          {!!rows.length && (
            <ul className="plan-diff-list">
              {rows.slice(0, limit).map((row) => (
                <li key={row.issue_id}>
                  <div className="plan-diff-issue">
                    <small data-kind={changeKind(row)}>{t(labels[changeKind(row)])}</small>
                    <NamedIssue value={row} />
                  </div>
                  <dl>
                    <div>
                      <dt>{t('before')}</dt>
                      <dd>
                        <Proposal baseline value={row.before} />
                      </dd>
                    </div>
                    <div>
                      <dt>{t('after')}</dt>
                      <dd>
                        <Proposal value={row.after} />
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          )}
          {rows.length > limit && (
            <button type="button" className="button" onClick={() => show(limit + batch)}>
              {t('show')}
            </button>
          )}
        </>
      )}
    </>
  )
}
