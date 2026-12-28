import { useQuery } from '@tanstack/react-query'
import type { FeedbackItem } from '../../../packages/contracts/src/feedback.js'
import { useText } from './locale'
import { useSite } from './work-context'
import { useServiceTime } from './service-common'
import { Problem } from './ui'
import { Loading } from './frame'
import { Names } from './FeedbackFields'
import { feedbackText } from './feedback-text'
import { itemPath } from './feedback-model'

export function FeedbackConflict({ id, retry }: { id: string; retry: (version: number) => void }) {
  const { key, api } = useSite()
  const t = useText(feedbackText)
  const time = useServiceTime()
  const query = useQuery({
    queryKey: [...key, itemPath(id), 'compare'],
    queryFn: ({ signal }) => api.request<FeedbackItem>(itemPath(id), { signal }),
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
  })
  const current = query.data
  return (
    <section role="alert" className="svc-stack idea-conflict">
      <p>{t('stale')}</p>
      {query.isError ? (
        <Problem reason={query.error} retry={() => void query.refetch()} />
      ) : !current || query.isFetching ? (
        <Loading />
      ) : (
        <>
          <strong>
            {current.source.name} · {t('revision')} {current.revision}
          </strong>
          <p>
            {current.author} · {current.organization} · {time(current.occurred_at)}
          </p>
          <blockquote className="feedback-quote">{current.body}</blockquote>
          <h4>{t('previous')}</h4>
          <Names owner={current.source.owner} people={current.approved_at ? current.readers : []} />
          {current.can_manage && (
            <button type="button" className="button" onClick={() => retry(current.version)}>
              {t('applyLatest')}
            </button>
          )}
        </>
      )}
    </section>
  )
}
