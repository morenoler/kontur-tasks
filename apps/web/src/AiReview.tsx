import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, Check, Clock, LoaderCircle, RefreshCw, X } from 'lucide-react'
import type { AiReceipt, AiSession, AiReview } from '../../../packages/contracts/src/ai-model.js'
import { useSite, useCommand, useInvalidate } from './work-context'
import { useText } from './locale'
import { Loading } from './frame'
import { Problem } from './ui'
import { useServiceTime, toggled } from './service-common'
import { aiText } from './ai-text'
import { aiRoute, aiSessions, displayLabel, isPending, missingParent } from './ai-model'
import { Change, Evidence, Journal, SourceLink } from './AiChanges'

function useSession(id: string) {
  const { key, api } = useSite()
  const route = aiRoute(id)
  return useQuery({
    queryKey: [...key, route],
    queryFn: ({ signal }) => api.request<AiSession>(route, { signal }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
    refetchInterval: (query) => {
      const state = query.state.data?.state
      if (!state || query.state.status === 'error') return false
      if (isPending(state)) return 800
      if (state === 'AWAITING_REVIEW') return 4000
      return false
    },
  })
}
type PanelProps = { id: string; onInsert?: (text: string) => void; onCancel?: () => void }
function Proposals({
  item,
  review,
  onInsert,
  stop,
  busy,
}: {
  item: AiSession
  review: AiReview
  onInsert?: PanelProps['onInsert']
  stop: () => void
  busy: boolean
}) {
  const { path } = useSite()
  const t = useText(aiText)
  const time = useServiceTime()
  const refresh = useInvalidate()
  const navigate = useNavigate()
  const [selected, select] = useState<string[]>([])
  const { diff, digest } = review
  const choices = diff.filter((d) => selected.includes(d.id))
  const editor = item.mode === 'EDITOR'
  const manual = item.mode === 'SEARCH' || item.mode === 'SUMMARY'
  const parent = missingParent(diff, selected)
  const apply = useCommand<AiReceipt>(async () => {
    const first = diff[0]
    if (first?.kind === 'QUERY')
      navigate(path('/search?' + new URLSearchParams({ mode: 'jql', jql: first.jql })))
    if (editor && onInsert)
      onInsert(choices.flatMap((c) => (c.kind === 'INSERT' ? [c.text] : [])).join('\n\n'))
    await refresh(aiSessions, '/issues', '/projects', '/search', '/home', '/boards')
  })
  const locked = busy || apply.isPending
  const failed = apply.isError
  const selectedIds = manual ? diff.map((a) => a.id) : selected
  function confirm() {
    if (locked || !selectedIds.length || parent || failed) return
    apply.mutate({
      path: aiRoute(item.id) + '/apply',
      options: { method: 'POST', version: item.version, body: { digest, selected_action_ids: selectedIds } },
    })
  }
  if (failed)
    return (
      <Problem
        reason={apply.error}
        retry={() => {
          apply.reset()
          select([])
          void refresh(aiRoute(item.id))
        }}
      />
    )
  return (
    <div className="svc-stack">
      <div className="svc-between">
        <h2>{t('review')}</h2>
        <div className="svc-actions muted small">
          <Clock size={14} aria-hidden />
          {t('expires')} <time dateTime={review.expires_at}>{time(review.expires_at)}</time>
        </div>
      </div>
      {review.warnings.map((k) => {
        const label = displayLabel(k)
        return label ? (
          <p key={k} className="note warning">
            {t(label)}
          </p>
        ) : null
      })}
      {item.mode === 'AGENT' && <Journal review={review} />}
      {diff.map((proposal, index) => {
        const checked = selected.includes(proposal.id)
        return (
          <article
            key={proposal.id}
            className={'svc-panel svc-stack ai-proposal' + (checked ? ' is-selected' : '')}
          >
            <header className="svc-between">
              <h3>
                {index + 1}. {t(proposal.kind)}
              </h3>
              {!manual && (!editor || onInsert) && (
                <label className="svc-check">
                  <input
                    type="checkbox"
                    aria-label={t('select') + ' ' + (index + 1)}
                    checked={checked}
                    disabled={locked}
                    onChange={() => select(toggled(selected, proposal.id))}
                  />
                  {t('pick')}
                </label>
              )}
            </header>
            <Change item={proposal} />
          </article>
        )
      })}
      {review.evidence_refs.length > 0 && <Evidence review={review} />}
      {parent && (
        <p role="alert" className="note warning">
          {t('parentRequired')}
        </p>
      )}
      {editor && !onInsert && <p className="small muted">{t('outside')}</p>}
      <div className="svc-actions ai-review-actions">
        {(!editor || onInsert) && (
          <button
            className="button primary"
            type="button"
            disabled={locked || !selectedIds.length || parent}
            onClick={confirm}
          >
            <ArrowRight size={16} aria-hidden />
            {t(item.mode === 'SEARCH' ? 'run' : editor ? 'insert' : 'apply')}
            {!manual && ' · ' + selected.length}
          </button>
        )}
        <button className="button" type="button" disabled={locked} onClick={stop}>
          <X size={15} aria-hidden />
          {t('cancel')}
        </button>
      </div>
    </div>
  )
}

export default function AiCurrent({ id, onInsert, onCancel }: PanelProps) {
  const t = useText(aiText)
  const refresh = useInvalidate()
  const result = useSession(id)
  const cancel = useCommand<AiReceipt>(async () => {
    onCancel?.()
    await refresh(aiSessions)
  })
  if (result.isError) return <Problem reason={result.error} retry={() => void result.refetch()} />
  if (!result.data) return <Loading />
  const item = result.data
  const stop = () =>
    cancel.mutate({
      path: aiRoute(id) + '/cancel',
      options: { method: 'POST', body: {}, version: item.version },
    })
  return (
    <section className="svc-stack">
      <header className="svc-between">
        <h2>{t(item.mode)}</h2>
        <div className="svc-actions">
          <span className="ai-badge" role="status">
            {t(item.state)}
          </span>
          <button
            type="button"
            className="button compact"
            aria-label={t('refresh')}
            disabled={result.isFetching}
            onClick={() => void result.refetch()}
          >
            <RefreshCw size={14} aria-hidden />
          </button>
        </div>
      </header>
      {cancel.isError && (
        <Problem
          reason={cancel.error}
          retry={() => {
            cancel.reset()
            void result.refetch()
          }}
        />
      )}
      {isPending(item.state) && (
        <div className="svc-panel svc-stack">
          <p className="svc-actions">
            <LoaderCircle className="spin" size={17} aria-hidden />
            {t('pending')}
          </p>
          <button className="button" type="button" disabled={cancel.isPending} onClick={stop}>
            {t('cancel')}
          </button>
        </div>
      )}
      {item.failure && (
        <p role="alert" className="note warning">
          {t(item.failure)}
        </p>
      )}
      {item.state === 'CANCELLED' && <div className="note">{t('cancelled')}</div>}
      {item.review && (
        <Proposals
          item={item}
          review={item.review}
          onInsert={onInsert}
          stop={stop}
          busy={cancel.isPending}
          key={item.review.digest}
        />
      )}
      {item.state === 'APPLIED' && (
        <div className="svc-panel svc-stack">
          <h3 className="svc-actions">
            <Check size={15} aria-hidden />
            {t('result')}
          </h3>
          {item.results
            .filter((r) => r.key)
            .map((r) => (
              <SourceLink key={r.action_id} issue={{ key: r.key! }} />
            ))}
          {['EDITOR', 'SEARCH', 'SUMMARY'].includes(item.mode) && (
            <p className="small muted">{t('noWrites')}</p>
          )}
        </div>
      )}
    </section>
  )
}
