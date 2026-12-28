import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Copy, FileSearch, Link2 } from 'lucide-react'
import type { AiAction, AiReview, AiValues } from '../../../packages/contracts/src/ai-model.js'
import { aiLabels, aiValueLabels, displayLabel } from './ai-model'
import { aiText } from './ai-text'
import { useServiceTime } from './service-common'
import { useText } from './locale'
import { useSite } from './work-context'

export function SourceLink({ issue }: { issue: { key: string; summary?: string } }) {
  const { path } = useSite()
  return (
    <Link className="ai-source" to={path('/i/' + encodeURIComponent(issue.key))}>
      <span>{issue.key}</span>
      {issue.summary && ' · ' + issue.summary}
    </Link>
  )
}
function ReadOnlyText({ value }: { value: string }) {
  const t = useText(aiText)
  const { notify } = useSite()
  const [manual, show] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      notify(t('copied'))
    } catch {
      show(true)
    }
  }
  return (
    <>
      <div className="ai-body">{value}</div>
      <div className="svc-actions">
        <button type="button" className="button compact" onClick={() => void copy()}>
          <Copy size={14} aria-hidden />
          {t('copy')}
        </button>
        {manual && (
          <span className="small" role="status">
            {t('copyHint')}
          </span>
        )}
      </div>
    </>
  )
}
function Values({ after, before }: { before?: AiValues; after: AiValues }) {
  const t = useText(aiText)
  return (
    <dl className="ai-values">
      {(Object.keys(aiValueLabels) as (keyof AiValues)[])
        .filter((key) => key in after)
        .map((key) => (
          <div key={key}>
            <dt className="muted small">{t(aiValueLabels[key])}</dt>
            <dd className={before ? 'ai-change' : ''}>
              {before && (
                <>
                  <span>
                    <span className="sr-only">{t('before')} </span>
                    {before[key] ?? '—'}
                  </span>
                  <ArrowRight size={16} aria-hidden />
                </>
              )}
              <span>
                <span className="sr-only">{t('after')} </span>
                {after[key] ?? '—'}
              </span>
            </dd>
          </div>
        ))}
    </dl>
  )
}

export function Change({ item }: { item: AiAction }) {
  const t = useText(aiText)
  switch (item.kind) {
    case 'CREATE':
      return (
        <>
          <div className="svc-actions small">
            <strong>{item.ref}</strong>
            <span className="ai-badge">{item.type_name}</span>
            {item.parent_ref && (
              <span>
                {t('parent')} · {item.parent_ref}
              </span>
            )}
          </div>
          <Values after={item.after} />
          {item.missing.length > 0 && (
            <p className="small muted">
              {t('missing')} · {item.missing.join(', ')}
            </p>
          )}
          {item.similar.length > 0 && (
            <details>
              <summary>
                {t('similar')} · {item.similar.length}
              </summary>
              <ul>
                {item.similar.map((s) => (
                  <li key={s.id}>
                    <SourceLink issue={s} />
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )
    case 'UPDATE':
      return (
        <>
          <SourceLink issue={item.issue} />
          <Values before={item.before} after={item.after} />
        </>
      )
    case 'COMMENT':
      return (
        <>
          <SourceLink issue={item.issue} />
          <div className="ai-body">{item.body}</div>
        </>
      )
    case 'LINK':
      return (
        <div className="svc-actions">
          <SourceLink issue={item.issue} />
          <Link2 size={15} aria-hidden />
          {t(item.relation)}
          <SourceLink issue={item.target} />
        </div>
      )
    case 'INSERT':
      return (
        <>
          <span className="small muted">{t(item.operation)}</span>
          <ReadOnlyText value={item.text} />
        </>
      )
    case 'QUERY':
      return (
        <>
          <code className="ai-body">{item.jql}</code>
          <div>
            <strong>{t('conditions')}</strong>
            <ul>
              {item.conditions.map((entry, i) => (
                <li key={i}>{entry}</li>
              ))}
            </ul>
          </div>
          {item.ambiguities.length > 0 && (
            <div className="ai-caution">
              <strong>{t('ambiguous')}</strong>
              <ul>
                {item.ambiguities.map((value, i) => (
                  <li key={i}>{value}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )
    case 'DRAFT':
      return <ReadOnlyText value={item.text} />
  }
}
export function Journal({ review }: { review: AiReview }) {
  const t = useText(aiText)
  return (
    <section className="svc-panel svc-stack">
      <h3>{t('journal')}</h3>
      <ol className="ai-timeline">
        {review.journal.map(({ step, items }) => (
          <li key={step}>
            <strong>{t(step)}</strong>
            <span>
              {step === 'READ'
                ? items.length
                : items
                    .map((i) => {
                      const key = displayLabel(i)
                      return key ? t(key) : t('budget') + ' ' + i
                    })
                    .join(' · ')}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}
export function Evidence({ review }: { review: AiReview }) {
  const t = useText(aiText)
  const time = useServiceTime()
  return (
    <section className="svc-panel svc-stack">
      <h3 className="svc-actions">
        <FileSearch size={17} aria-hidden />
        {t('evidence')} · {review.evidence_refs.length}
      </h3>
      <ol className="ai-facts">
        {review.evidence_refs.map((e) => (
          <li key={e.ref}>
            <div className="svc-actions small">
              <strong>[{e.ref}]</strong>
              <SourceLink issue={{ key: e.issue_key }} />
              <span>{t(aiLabels[e.field])}</span>
              {e.at && (
                <time className="muted" dateTime={e.at}>
                  {time(e.at)}
                </time>
              )}
            </div>
            <div className="ai-body">{e.value}</div>
          </li>
        ))}
      </ol>
    </section>
  )
}
