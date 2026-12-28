import { BookOpen, ThumbsDown, ThumbsUp } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import type { ArticleReading, ArticleSuggestion } from '../../../packages/contracts/src/service-knowledge.js'
import { useSite, useCommand, useDebounced, useInvalidate } from './work-context'
import { useServiceQuery } from './service-common'
import { serviceText } from './service-text'
import { common, useText, useLocale } from './locale'
import { Loading } from './frame'
import { Problem } from './ui'

function Article({ route, id, requestId }: { route: string; id: string; requestId?: string }) {
  const { api, key } = useSite()
  const t = useText(serviceText)
  const base = useText(common)
  const refresh = useInvalidate()
  const endpoint = route + '/articles/' + encodeURIComponent(id)
  const [openId] = useState(() => crypto.randomUUID())
  const body = requestId ? { request_id: requestId } : {}
  const query = useQuery({
    queryKey: [...key, endpoint + '/open', openId],
    gcTime: 0,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    queryFn: ({ signal }) =>
      api.request<ArticleReading>(endpoint + '/open', {
        signal,
        method: 'POST',
        idempotencyKey: openId,
        body,
      }),
  })
  const vote = useCommand<{ helpful: boolean }>(async () => {
    await refresh(route + '/articles?')
  })
  if (query.isError) return <Problem reason={query.error} retry={() => void query.refetch()} />
  if (query.isPending) return <Loading />
  const item = query.data
  const rated = vote.data?.helpful ?? item.current_rating
  return (
    <article className="svc-stack">
      <h2>{item.title}</h2>
      <div className="svc-text">{item.body}</div>
      {rated === null ? (
        <div className="svc-line">
          <strong>{t('useful')}</strong>
          {[true, false].map((helpful) => (
            <button
              type="button"
              className="button"
              key={String(helpful)}
              disabled={vote.isPending}
              onClick={() =>
                vote.mutate({
                  path: endpoint + '/rating',
                  options: { method: 'POST', body: { ...body, revision_id: item.revision_id, helpful } },
                })
              }
            >
              {helpful ? <ThumbsUp size={16} aria-hidden /> : <ThumbsDown size={16} aria-hidden />}
              {base(helpful ? 'yes' : 'no')}
            </button>
          ))}
        </div>
      ) : (
        <p className="small muted" role="status">
          {t('rated')} · {base(rated ? 'yes' : 'no')}
        </p>
      )}
      {vote.isError && <Problem reason={vote.error} />}
    </article>
  )
}
export function Suggestions({ route, subject }: { route: string; subject: string }) {
  const { locale } = useLocale()
  const t = useText(serviceText)
  const value = subject.trim().slice(0, 255)
  const q = useDebounced(value, 350)
  const [opened, setOpened] = useState('')
  const list = useServiceQuery<{ data: ArticleSuggestion[] }>(
    route + '/articles?' + new URLSearchParams({ q, language: locale }),
    !!q,
  )
  if (!q || q !== value || !list.isSuccess || !list.data.data.length) return null
  return (
    <aside className="svc-stack portal-suggestions">
      <h3 className="svc-line">
        <BookOpen size={16} aria-hidden />
        {t('help')}
      </h3>
      {list.data.data.slice(0, 5).map((row) => (
        <div key={row.id} className="svc-stack">
          <button
            type="button"
            className="svc-link"
            aria-expanded={opened === row.id}
            onClick={() => setOpened(opened === row.id ? '' : row.id)}
          >
            {row.title}
          </button>
          {opened === row.id ? (
            <Article route={route} id={row.id} />
          ) : (
            <p className="small muted">{row.excerpt}</p>
          )}
        </div>
      ))}
    </aside>
  )
}
export function ArticlePage({ route }: { route: string }) {
  const { articleId = '' } = useParams()
  const [params] = useSearchParams()
  const { path } = useSite()
  const t = useText(serviceText)
  const request = params.get('request_id') ?? undefined
  return (
    <section className="svc-stack svc-panel">
      <Link to={path(route + (request ? '/requests/' + encodeURIComponent(request) : ''))}>
        ← {t(request ? 'request' : 'catalog')}
      </Link>
      <Article key={articleId + request} id={articleId} requestId={request} route={route} />
    </section>
  )
}
