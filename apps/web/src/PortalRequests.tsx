import { PortalLoans } from './PortalLoans'
import { ChevronRight, LockKeyhole, Send } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import type { PortalRequest, PortalRequests, PortalReply } from '../../../packages/contracts/src/service.js'
import { useSite, useCommand, useInvalidate, usePages, useDebounced } from './work-context'
import { SelectField, useServiceQuery, useServiceTime } from './service-common'
import { common, useText } from './locale'
import { serviceText } from './service-text'
import { Answers } from './ServiceAnswers'
import { FilePicker, useServiceFiles, PortalFiles } from './ServiceFiles'
import { AttachedForms } from './PortalForms'
import { Problem, Submit, Blank, More, SearchBox } from './ui'
import { Loading } from './frame'
import { requestSearch, type RequestFilter } from './portal-model'

export function Requests({ route }: { route: string }) {
  const { path } = useSite()
  const t = useText(serviceText)
  const time = useServiceTime()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<RequestFilter>('all')
  const query = requestSearch(useDebounced(search), filter)
  const list = usePages<PortalRequests['data'][number]>(
    route + '/requests' + (query ? '?' + query : ''),
    true,
    () => 30000,
  )
  return (
    <section className="svc-stack">
      <h1>{t('requests')}</h1>
      <div className="svc-line svc-toolbar">
        <SearchBox
          label={t('search')}
          clear={t('clear')}
          value={search}
          onChange={(v) => setSearch(v.slice(0, 200))}
        />
        <select
          className="control"
          aria-label={t('filter')}
          value={filter}
          onChange={(event) => setFilter(event.target.value as RequestFilter)}
        >
          {(['all', 'open', 'closed'] as const).map((item) => (
            <option key={item} value={item}>
              {t(item)}
            </option>
          ))}
        </select>
      </div>
      {list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : list.items.length ? (
        <>
          {list.items.map((item) => (
            <Link className="portal-card" key={item.id} to={path(route + '/requests/' + item.id)}>
              <div>
                <p className="small muted">
                  {item.key} · {item.service}
                </p>
                <h2>{item.summary}</h2>
                <p className="small muted">
                  {t('updated')} · {time(item.updated_at)}
                </p>
              </div>
              <span className={'badge ' + (item.closed ? 'positive' : '')}>{item.status}</span>
              <ChevronRight size={17} aria-hidden />
            </Link>
          ))}
          <More list={list} />
        </>
      ) : (
        <Blank title={t('empty')} />
      )}
    </section>
  )
}

function useSavedRequest(route: string) {
  const { key } = useSite()
  const cache = useQueryClient()
  return async (result: PortalRequest) => {
    // The write response is already the customer's authorized projection.
    // Never wait on a redundant second download before showing the saved reply.
    const queryKey = [...key, route]
    await cache.cancelQueries({ queryKey, exact: true })
    cache.setQueryData<PortalRequest>(queryKey, (current) =>
      !current || current.version > result.version ? current : result,
    )
  }
}

function Reply({
  route,
  portal,
  request,
  canUpload,
}: {
  route: string
  portal: string
  request: string
  canUpload: boolean
}) {
  const t = useText(serviceText)
  const { notify } = useSite()
  const apply = useSavedRequest(route)
  const [body, setBody] = useState('')
  const files = useServiceFiles({ portal, request_id: request })
  const save = useCommand<PortalRequest>(async (result) => {
    setBody('')
    files.reset()
    await apply(result)
    notify(t('sent'))
  })
  return (
    <form
      className="svc-stack svc-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (!body.trim() || save.isPending || !files.ready) return
        const input: PortalReply = { body: body.trim(), attachment_ids: files.ids }
        save.mutate({ path: route + '/replies', options: { method: 'POST', body: input } })
      }}
    >
      <label className="field">
        {t('reply')}
        <textarea
          className="control"
          rows={4}
          maxLength={30000}
          required
          value={body}
          disabled={save.isPending}
          onChange={(event) => setBody(event.target.value)}
        />
      </label>
      {canUpload && <FilePicker files={files} disabled={save.isPending} />}
      {save.isError && <Problem reason={save.error} />}
      <Submit busy={save.isPending} disabled={!body.trim() || !files.ready} icon={Send}>
        {t('sendReply')}
      </Submit>
    </form>
  )
}

function Access({ item, route }: { item: PortalRequest; route: string }) {
  const t = useText(serviceText)
  const base = useText(common)
  const refresh = useInvalidate()
  const { notify } = useSite()
  const [choice, choose] = useState(item.shared_org?.id ?? '')
  const apply = useSavedRequest(route)
  const save = useCommand<PortalRequest>(async (result) => {
    await apply(result)
    notify(t('shared'))
  })
  return (
    <section className="svc-panel svc-stack">
      <h3>{t('share')}</h3>
      <div className="svc-line">
        <LockKeyhole size={15} aria-hidden />
        <span>{item.shared_org?.name ?? t('private')}</span>
      </div>
      {item.can_share && (item.organizations.length > 0 || item.shared_org) && (
        <form
          className="svc-stack"
          onSubmit={(event) => {
            event.preventDefault()
            if (!save.isPending)
              save.mutate({
                path: route + '/share',
                options: { method: 'PUT', version: item.version, body: { shared_org_id: choice || null } },
              })
          }}
        >
          <SelectField label={t('organization')} value={choice} onChange={choose}>
            <option value="">{t('private')}</option>
            {item.organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.name}
              </option>
            ))}
          </SelectField>
          {choice && <p className="small muted">{t('shareHint')}</p>}
          {save.isError && <Problem reason={save.error} retry={() => void refresh(route)} />}
          <Submit busy={save.isPending} disabled={choice === (item.shared_org?.id ?? '')}>
            {base('save')}
          </Submit>
        </form>
      )}
    </section>
  )
}

function Rating({ item, route }: { item: PortalRequest; route: string }) {
  const t = useText(serviceText)
  const refresh = useInvalidate()
  const [score, setScore] = useState(0)
  const [comment, setComment] = useState('')
  const apply = useSavedRequest(route)
  const save = useCommand<NonNullable<PortalRequest['rating']>>((rating) =>
    apply({ ...item, can_rate: false, rating }),
  )
  if (item.rating)
    return (
      <section className="svc-panel svc-stack">
        <h3>
          {t('rating')} · {item.rating.score}/5
        </h3>
        <p className="svc-text">{item.rating.comment}</p>
      </section>
    )
  if (!item.can_rate) return null
  return (
    <form
      className="svc-stack svc-form svc-panel"
      onSubmit={(event) => {
        event.preventDefault()
        if (score && !save.isPending)
          save.mutate({
            path: route + '/rating',
            options: { method: 'POST', body: { score, comment: comment.trim() } },
          })
      }}
    >
      <fieldset className="svc-group">
        <legend>{t('rate')}</legend>
        <div className="svc-line">
          {[1, 2, 3, 4, 5].map((n) => (
            <label className="svc-check" key={n}>
              <input type="radio" name="score" value={n} checked={n === score} onChange={() => setScore(n)} />
              {n}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="field">
        {t('comment')}
        <textarea
          className="control"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          rows={3}
          maxLength={2000}
        />
      </label>
      {save.isError && <Problem reason={save.error} retry={() => void refresh(route)} />}
      <Submit busy={save.isPending} disabled={!score}>
        {t('sendRating')}
      </Submit>
    </form>
  )
}
export function RequestPage({ route: portal, canUpload }: { route: string; canUpload: boolean }) {
  const t = useText(serviceText)
  const { requestId = '' } = useParams()
  const { path } = useSite()
  const time = useServiceTime()
  const route = portal + '/requests/' + encodeURIComponent(requestId)
  const query = useServiceQuery<PortalRequest>(route, true, 30000)
  if (query.isError) return <Problem reason={query.error} retry={() => void query.refetch()} />
  if (query.isPending) return <Loading />
  const item = query.data
  return (
    <article className="svc-stack" key={item.id}>
      <header className="svc-stack">
        <div className="svc-between">
          <span className="small muted">
            {item.key} · {item.service}
          </span>
          <span className="badge">{item.status}</span>
        </div>
        <h1>{item.summary}</h1>
        <span className="small muted">
          {t('created')} · {time(item.created_at)} · {t('updated')} · {time(item.updated_at)}
        </span>
      </header>
      <div className="svc-request-grid">
        <div className="svc-stack">
          <details className="svc-panel">
            <summary>{t('myAnswers')}</summary>
            <Answers form={item.form} answers={item.answers} />
          </details>
          <PortalFiles files={item.attachments} route={route} />
          <AttachedForms route={route} forms={item.forms} />
          <section className="svc-stack svc-panel">
            <h2>{t('discussion')}</h2>
            {!item.replies.length && <p className="muted">{t('emptyReplies')}</p>}
            {item.replies.map((reply) => (
              <article key={reply.id} className={'svc-stack portal-reply' + (reply.mine ? ' mine' : '')}>
                <header className="svc-between">
                  <strong>{reply.author}</strong>
                  <time className="small muted" dateTime={reply.created_at}>
                    {time(reply.created_at)}
                  </time>
                </header>
                {!reply.article_id && <p className="svc-text">{reply.body}</p>}
                {reply.article_id && (
                  <Link to={path(portal + '/articles/' + reply.article_id + '?request_id=' + item.id)}>
                    {t('read')}
                  </Link>
                )}
                <PortalFiles files={reply.attachments} route={route} />
              </article>
            ))}
            {item.can_reply && (
              <Reply route={route} portal={portal} request={item.id} canUpload={canUpload} />
            )}
          </section>
        </div>
        <div className="svc-stack">
          <Access item={item} route={route} key={item.version} />
          <PortalLoans route={route} />
          <Rating item={item} route={route} />
        </div>
      </div>
    </article>
  )
}
