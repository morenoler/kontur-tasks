import { useState, type FormEvent } from 'react'
import { Check, CircleCheck, CircleX, Clock3, X } from 'lucide-react'
import type { IssueDetail } from '../../../packages/contracts/src/types.js'
import type { Approval, Vote, VoteResult } from '../../../packages/contracts/src/approvals.js'
import { approvalText } from './approval-text'
import { useLocale, useText } from './locale'
import { formatDate } from './projects'
import { failure } from './identity'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import { Avatar, Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import './styles/approvals.css'

type Ballot = { decision: Vote['decision']; round: Approval }
function VoteDialog({
  ballot,
  latest,
  issue,
  close,
}: {
  ballot: Ballot
  latest: Approval
  issue: IssueDetail
  close: () => void
}) {
  const t = useText(approvalText)
  const { notify } = useSite()
  const refresh = useInvalidate()
  const { decision, round } = ballot
  const [text, setText] = useState('')
  const submit = useCommand<VoteResult>(async () => {
    close()
    notify(t('saved'))
    await refresh('/issues/', '/home', '/boards/', '/search', '/notifications')
  })
  const changed =
    latest.id !== round.id || latest.version !== round.version || !latest.decisions.includes(decision)
  const status = failure(submit.error).status
  const stale = changed || status === 412 || status === 409
  const reject = decision === 'REJECT'
  function send(event: FormEvent) {
    event.preventDefault()
    if (submit.isPending || stale) return
    const comment = text.trim()
    submit.mutate(
      {
        path: '/approvals/' + round.id + '/votes',
        options: { method: 'POST', version: round.version, body: { decision, ...(comment && { comment }) } },
      },
      {
        onError: () => void refresh('/issues/' + issue.id + '/approvals'),
      },
    )
  }
  return (
    <Dialog title={t(reject ? 'rejectQuestion' : 'approveQuestion')} onClose={close} busy={submit.isPending}>
      <form className="dialog-form" onSubmit={send} onKeyDownCapture={requireConfirmation}>
        <strong>
          {issue.key} · {issue.summary}
        </strong>
        <p className="small muted">
          {t('round')} {round.round} · {t('dialogInfo')} {reject && t('rejectInfo')}
        </p>
        <label className="field">
          {t('comment')}
          <textarea
            className="control"
            rows={4}
            data-focus
            value={text}
            placeholder={t('optional')}
            maxLength={4000}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {stale ? (
          <div className="note warning" role="alert">
            {t('changed')}
          </div>
        ) : (
          submit.error && (
            <Problem reason={submit.error}>
              {status === 422 || status === 403 ? t('failed') : undefined}
            </Problem>
          )
        )}
        <div className="dialog-actions">
          <Cancel disabled={submit.isPending} onClick={close} />
          <Submit busy={submit.isPending} disabled={stale} danger={reject}>
            {t('confirm')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

function Round({ round, choose }: { round: Approval; choose?: (ballot: Ballot) => void }) {
  const t = useText(approvalText)
  const { session } = useSite()
  const { locale } = useLocale()
  const approved = round.voters.filter((v) => v.decision === 'APPROVE').length
  return (
    <article className={'approval-round state-' + round.state}>
      <header>
        <strong>
          {t('round')} {round.round}
        </strong>
        <span className="badge">{t(round.state)}</span>
        <span className="small muted">
          {t(round.policy)} · {approved} {t('of')} {round.quorum}
        </span>
      </header>
      {round.state === 'OPEN' && <progress value={approved} max={round.quorum} aria-label={t('quorum')} />}
      <ul>
        {round.voters.map((v) => {
          const Icon = v.decision === 'APPROVE' ? CircleCheck : v.decision === 'REJECT' ? CircleX : Clock3
          return (
            <li key={v.user_id}>
              <Avatar id={v.user_id} name={v.name} size="small" />
              <span className="approval-name">{v.name}</span>
              <span className={'vote-summary ' + (v.decision ?? '')}>
                <Icon size={15} aria-hidden />
                {t(!v.decision ? 'pending' : v.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED')}
              </span>
              {v.voted_at && (
                <time className="small muted" dateTime={v.voted_at}>
                  {formatDate(v.voted_at, locale, session.user.timezone, true)}
                </time>
              )}
              {v.comment && <p>{v.comment}</p>}
            </li>
          )
        })}
      </ul>
      {choose && round.decisions.length > 0 && (
        <div className="approval-buttons">
          {round.decisions.map((decision) => {
            const approve = decision === 'APPROVE',
              Icon = approve ? Check : X
            return (
              <button
                type="button"
                key={decision}
                className={'button compact' + (approve ? ' primary' : '')}
                onClick={() => choose({ round, decision })}
              >
                <Icon size={16} aria-hidden />
                {t(decision)}
              </button>
            )
          })}
        </div>
      )}
    </article>
  )
}

export default function ApprovalPanel({ issue }: { issue: IssueDetail }) {
  const t = useText(approvalText)
  const { tenant } = useSite()
  const allowed = tenant.role !== 'guest' && tenant.role !== 'customer'
  const rounds = usePages<Approval>('/issues/' + issue.id + '/approvals', allowed)
  const [ballot, choose] = useState<Ballot>()
  if (!allowed) return null
  if (rounds.isError) return <Problem reason={rounds.error} retry={() => void rounds.refetch()} />
  const [latest, ...older] = rounds.items
  if (!latest) return null
  return (
    <section className="approval-panel" aria-label={t('title')}>
      <h3>{t('title')}</h3>
      <Round round={latest} choose={choose} />
      {older.length > 0 && (
        <details>
          <summary>{t('history')}</summary>
          {older.map((r) => (
            <Round key={r.id} round={r} />
          ))}
          <More list={rounds} />
        </details>
      )}
      {ballot && <VoteDialog ballot={ballot} issue={issue} latest={latest} close={() => choose(undefined)} />}
    </section>
  )
}
