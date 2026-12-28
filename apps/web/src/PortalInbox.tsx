import { Fragment, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import type { CustomerReview, ChannelReceipt } from '../../../packages/contracts/src/service-channels.js'
import type { PortalDecision } from '../../../packages/contracts/src/service.js'
import { useSite, useCommand, useInvalidate, usePages } from './work-context'
import { useServiceQuery, useServiceTime } from './service-common'
import { useText } from './locale'
import { serviceText } from './service-text'
import { queueText } from './queue-text'
import { inboxText } from './portal-inbox-text'
import { Blank, More, Problem, Submit, requireConfirmation } from './ui'
import { Loading } from './frame'

function VerifyMessage({ route, item }: { route: string; item: CustomerReview }) {
  const t = useText(inboxText)
  const source = useText(queueText)
  const time = useServiceTime()
  const { notify } = useSite()
  const refresh = useInvalidate()
  const confirm = useCommand<ChannelReceipt>(async (result) => {
    await refresh(route + '/messages', route + '/requests')
    notify(t(result.state === 'PROCESSED' ? 'delivery' : 'failed'))
  })
  return (
    <article className="svc-panel svc-stack">
      <header className="svc-between">
        <h2>{item.subject || source(item.kind)}</h2>
        <span className="small muted">
          {source(item.kind)} · {time(item.created_at)}
        </span>
      </header>
      <strong>{t(item.is_reply ? 'reply' : 'new')}</strong>
      <p className="svc-text">{item.body}</p>
      {!!item.answers.length && (
        <dl className="profile-data">
          {item.answers.map((value) => (
            <Fragment key={value.key}>
              <dt>{value.label}</dt>
              <dd className="svc-text">{value.value}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {confirm.isError && <Problem reason={confirm.error} retry={() => void refresh(route + '/messages')} />}
      <button
        type="button"
        className="button primary"
        disabled={confirm.isPending}
        onClick={() =>
          confirm.mutate({
            path: route + '/messages/' + item.id + '/confirm',
            options: { method: 'POST', version: item.version },
          })
        }
      >
        {t('confirm')}
      </button>
    </article>
  )
}
export function PortalMessages({ route }: { route: string }) {
  const t = useText(inboxText)
  const list = usePages<CustomerReview>(route + '/messages')
  return (
    <section className="svc-stack">
      <h1>{t('verify')}</h1>
      {list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : !list.items.length ? (
        <Blank title={t('noMessages')} />
      ) : (
        <>
          <p>{t('review')}</p>
          {list.items.map((item) => (
            <VerifyMessage key={item.id} item={item} route={route} />
          ))}
          <More list={list} />
        </>
      )}
    </section>
  )
}

function DecisionForm({ route, item }: { route: string; item: PortalDecision }) {
  const t = useText(serviceText)
  const inbox = useText(inboxText)
  const { notify } = useSite()
  const refresh = useInvalidate()
  const [decision, setDecision] = useState<'APPROVE' | 'REJECT'>()
  const [comment, setComment] = useState('')
  const save = useCommand(async () => {
    await refresh(route + '/approvals')
    notify(inbox('recorded'))
  })
  return (
    <form
      className="svc-stack"
      onKeyDown={requireConfirmation}
      onSubmit={(event) => {
        event.preventDefault()
        if (decision && !save.isPending)
          save.mutate({
            path: route + '/approvals/' + item.id + '/votes',
            options: {
              method: 'POST',
              version: item.version,
              body: { decision, comment: comment.trim() || undefined },
            },
          })
      }}
    >
      <fieldset className="svc-group">
        <legend>{t('decision')}</legend>
        <div className="svc-line">
          {(['APPROVE', 'REJECT'] as const).map((value) => (
            <label key={value} className="svc-check">
              <input
                type="radio"
                name="decision"
                checked={decision === value}
                required
                onChange={() => setDecision(value)}
              />
              {t(value === 'APPROVE' ? 'approve' : 'reject')}
            </label>
          ))}
        </div>
        <label className="field">
          {t('comment')}
          <textarea
            className="control"
            maxLength={4000}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            rows={3}
          />
        </label>
      </fieldset>
      <p className="small muted">{t('decisionHint')}</p>
      {save.isError && <Problem reason={save.error} retry={() => void refresh(route + '/approvals')} />}
      <Submit busy={save.isPending} disabled={!decision}>
        {t('confirmDecision')}
      </Submit>
    </form>
  )
}
export function ApprovalPage({ route }: { route: string }) {
  const { approvalId = '' } = useParams()
  const t = useText(serviceText)
  const { path } = useSite()
  const query = useServiceQuery<PortalDecision>(
    route + '/approvals/' + encodeURIComponent(approvalId),
    true,
    30000,
  )
  if (query.isError) return <Problem reason={query.error} retry={() => void query.refetch()} />
  if (query.isPending) return <Loading />
  const item = query.data
  return (
    <article className="svc-stack svc-panel">
      <Link to={path(route + '/approvals')}>← {t('approvals')}</Link>
      <p className="small muted">
        {item.key} · {item.service} · {t('round')} {item.round}
      </p>
      <h1>{item.summary}</h1>
      <div className="svc-line">
        <span className="badge">{t(item.state)}</span>
        {item.decision && (
          <span>
            {t('decision')} · {t(item.decision)}
          </span>
        )}
      </div>
      {item.can_vote && !item.decision && (
        <DecisionForm key={item.id + item.version} item={item} route={route} />
      )}
    </article>
  )
}
export function Approvals({ route }: { route: string }) {
  const { path } = useSite()
  const t = useText(serviceText)
  const list = usePages<PortalDecision>(route + '/approvals')
  return (
    <section className="svc-stack">
      <h1>{t('approvals')}</h1>
      {list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : !list.items.length ? (
        <Blank title={t('emptyApprovals')} />
      ) : (
        <>
          {list.items.map((item) => (
            <Link className="portal-card" key={item.id} to={path(route + '/approvals/' + item.id)}>
              <div>
                <h2>{item.summary}</h2>
                <p className="small muted">
                  {item.key} · {item.service} · {t('round')} {item.round}
                </p>
              </div>
              <span>{t(item.state)}</span>
            </Link>
          ))}
          <More list={list} />
        </>
      )}
    </section>
  )
}
