import { DateSpan } from './DayStamp'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2, CircleAlert, Clock3, XCircle } from 'lucide-react'
import type {
  Baseline,
  Commitment,
  Increment,
  TeamAnswer,
} from '../../../packages/contracts/src/portfolio-model.js'
import { Paragraph } from './DiscoveryControls'
import { IssueLink } from './issue-context'
import { useLocale, useText } from './locale'
import { portfolioText } from './portfolio-text'
import { periods, PortfolioActions } from './PortfolioFields'
import { useServiceTime } from './service-common'
import { Dialog } from './ui'
import { useCommand, useInvalidate, useSite } from './work-context'

export function DecisionPill({ value }: { value: Commitment['state'] }) {
  const t = useText(portfolioText)
  const Icon = value === 'PENDING' ? Clock3 : value === 'CONFIRMED' ? CheckCircle2 : XCircle
  return (
    <span className={'pf-state is-' + value}>
      <Icon aria-hidden size={15} />
      {t(value)}
    </span>
  )
}

export function EpicRows({
  items,
  preview = false,
}: {
  items: Baseline['epics'] | Increment['epics']
  preview?: boolean
}) {
  const t = useText(portfolioText)
  const { locale } = useLocale()
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  if (!items.length) return <p className="muted">{t('emptyScope')}</p>
  return (
    <ul className="pf-scope">
      {items.map((e) => {
        const live = 'ready' in e ? e : null
        return (
          <li key={e.issue_id}>
            <div className="pf-epic">
              <div>
                {preview ? (
                  <strong>{e.key}</strong>
                ) : (
                  <IssueLink className="svc-link" issueKey={e.key}>
                    {e.key}
                  </IssueLink>
                )}
                {' · '}
                {e.summary}
                {live?.done && <span className="pf-done"> · {t('done')}</span>}
              </div>
              <span className="muted small">
                {e.team_name ?? '—'}
                {e.points !== null && (
                  <>
                    {' '}
                    · {t('points')} {number.format(e.points)}
                  </>
                )}
                {e.seconds !== null && (
                  <>
                    {' '}
                    · {t('hours')} {number.format(e.seconds / 3600)}
                  </>
                )}
              </span>
              {!e.included ? (
                <small className="pf-risk">{t('excluded')}</small>
              ) : (
                live && !live.ready && <small className="pf-risk">{t('needsDates')}</small>
              )}
              {live?.blocked && (
                <div className="svc-actions pf-risk small">
                  <CircleAlert aria-hidden size={15} />
                  <strong>{t('blocked')}</strong>
                  {live.blockers.map((b) =>
                    preview ? (
                      <span key={b.id}>{b.key}</span>
                    ) : (
                      <IssueLink key={b.id} issueKey={b.key} title={b.summary}>
                        {b.key}
                      </IssueLink>
                    ),
                  )}
                </div>
              )}
            </div>
            <span className="pf-dates">
              <DateSpan start={e.start_date} end={e.due_date} />
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function teamEpics(item: Increment, team: Commitment) {
  const selected = new Set(team.epic_ids)
  return item.epics.filter((epic) => selected.has(epic.issue_id))
}

function Answer({ team, item, close }: { team: Commitment; item: Increment; close: () => void }) {
  const t = useText(portfolioText)
  const { notify } = useSite()
  const refresh = useInvalidate()
  const [decision, set] = useState<TeamAnswer['decision'] | ''>('')
  const [note, write] = useState('')
  const scope = teamEpics(item, team)
  const canConfirm = scope.length === team.epic_ids.length && scope.length > 0 && scope.every((e) => e.ready)
  const ready = decision === 'DECLINED' || (decision === 'CONFIRMED' && canConfirm)
  const save = useCommand(async () => {
    await refresh('/portfolio/')
    close()
    notify(t('answerSaved'))
  })
  return (
    <Dialog title={t('decision') + ' · ' + team.team.name} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || save.isPending || !decision) return
          const body: TeamAnswer = {
            team_id: team.team.id,
            decision,
            ...(note.trim() ? { note: note.trim() } : {}),
          }
          save.mutate({
            path: periods + '/' + item.id + '/commitments',
            options: { method: 'POST', version: team.version, body },
          })
        }}
      >
        <div>
          <strong>
            {item.name} · <DateSpan start={item.start_date} end={item.end_date} />
          </strong>
          <p className="small muted">
            {t('baseline')} {item.baseline_no} · {t('revision')} {item.scenario_version}
          </p>
        </div>
        <EpicRows items={scope} preview />
        <fieldset className="svc-group">
          <legend>{t('decision')}</legend>
          <label className="svc-check">
            <input
              type="radio"
              name="decision"
              checked={decision === 'CONFIRMED'}
              disabled={!canConfirm}
              onChange={() => set('CONFIRMED')}
            />
            {t('confirm')}
          </label>
          <label className="svc-check">
            <input
              type="radio"
              name="decision"
              checked={decision === 'DECLINED'}
              onChange={() => set('DECLINED')}
            />
            {t('decline')}
          </label>
        </fieldset>
        <Paragraph label={t('note')} value={note} onChange={write} maxLength={2000} required={false} />
        <PortfolioActions save={save} ready={ready} close={close} label={t('send')} />
      </form>
    </Dialog>
  )
}

export default function PortfolioScope({ item }: { item: Increment }) {
  const t = useText(portfolioText)
  const time = useServiceTime()
  const { path } = useSite()
  const [active, show] = useState<{ team: Commitment; item: Increment } | null>(null)
  const linked = new Set(item.commitments.flatMap((c) => c.epic_ids))
  const unassigned = item.epics.filter((e) => !linked.has(e.issue_id))
  return (
    <section className="svc-stack">
      <h2>{t('teams')}</h2>
      {!item.commitments.length && <p className="muted">{t('emptyTeams')}</p>}
      {item.commitments.map((c) => (
        <article key={c.id} className="svc-panel svc-stack pf-team" aria-label={c.team.name}>
          <header className="svc-between">
            <div className="svc-actions">
              <h3>
                <Link to={path('/teams/' + c.team.id)}>{c.team.name}</Link>
              </h3>
              <DecisionPill value={c.state} />
            </div>
            {c.can_decide && (
              <button type="button" className="button compact" onClick={() => show({ team: c, item })}>
                {t(c.state === 'PENDING' ? 'review' : 'revise')}
              </button>
            )}
          </header>
          <EpicRows items={teamEpics(item, c)} />
          <footer className="small">
            <span className="muted">
              {t('baseline')} {c.baseline_no} · {t('revision')} {c.scenario_version}
              {c.decided_by && (
                <>
                  {' '}
                  · {c.decided_by.name} · {time(c.decided_at)}
                </>
              )}
            </span>
            {c.note && <p className="pf-note">{c.note}</p>}
          </footer>
        </article>
      ))}
      {!!unassigned.length && (
        <div className="svc-panel">
          <h3>{t('scope')}</h3>
          <EpicRows items={unassigned} />
        </div>
      )}
      {active && item.commitments.some((c) => c.id === active.team.id && c.can_decide) && (
        <Answer {...active} close={() => show(null)} />
      )}
    </section>
  )
}
