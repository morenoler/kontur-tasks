import { DayStamp } from './DayStamp'
import { ArrowLeft, Check, Link2, MessageCircle, Plus, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { OpsService, IncidentEscalations } from '../../../packages/contracts/src/ops-services.js'
import type { Incident } from '../../../packages/contracts/src/ops-incidents.js'
import { opsText } from './ops-text'
import { incidentText } from './ops-incident-text'
import { canCloseIncident } from './ops-incidents'
import { useText } from './locale'
import { useSite, useInvalidate } from './work-context'
import { useServiceQuery, useServiceTime } from './service-common'
import { Problem } from './ui'
import { Loading } from './frame'
import { ProblemEditor } from './OpsProblems'
import { IncidentActions, useIncidentAction, type IncidentForm } from './IncidentActions'

type Props = { project: ProjectDetail; service: OpsService; id: string; back: () => void }
type Editing = { form: IncidentForm | 'problem'; incident: Incident }
function Escalations({ incident }: { incident: Incident }) {
  const t = useText(incidentText),
    ops = useText(opsText)
  const time = useServiceTime()
  const data = useServiceQuery<IncidentEscalations>(
    '/ops/incidents/' + incident.id + '/escalations',
    true,
    incident.state === 'DETECTED' ? 15000 : false,
  )
  return (
    <section className="svc-panel svc-stack" aria-label={t('escalations')}>
      <h3>{t('escalations')}</h3>
      {data.isError ? (
        <Problem reason={data.error} retry={() => void data.refetch()} />
      ) : data.isPending ? (
        <Loading />
      ) : !data.data.data.length ? (
        <p className="field-hint">{t('noEscalations')}</p>
      ) : (
        <div>
          {data.data.data.map((row) => (
            <div key={row.id} className="svc-row">
              <div className="svc-between">
                <strong>
                  {ops(row.step)} · {row.recipient_name ?? ops('unavailable')}
                </strong>
                <span className={'badge' + (row.result === 'SENT' ? ' positive' : '')}>
                  {ops(row.result)}
                </span>
              </div>
              <p className="field-hint">
                {ops(row.channel)} · {t('scheduled')} {time(row.scheduled_at)}
              </p>
              {row.sent_at && (
                <p className="field-hint">
                  {t('delivered')} · {time(row.sent_at)}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function Timeline({ incident }: { incident: Incident }) {
  const t = useText(incidentText)
  const time = useServiceTime()
  return (
    <section className="svc-panel svc-stack" aria-label={t('timeline')}>
      <h3>{t('timeline')}</h3>
      <ol className="ops-timeline">
        {incident.events.map((event) => (
          <li key={event.id} className={'ops-event-' + event.kind}>
            <div className="svc-between">
              <strong>{t(event.kind)}</strong>
              <time className="field-hint" dateTime={event.at}>
                {time(event.at)}
              </time>
            </div>
            {event.author && <p className="field-hint">{event.author}</p>}
            <p className="ops-pre">{event.text}</p>
          </li>
        ))}
      </ol>
      {!incident.events.length && <p className="field-hint">{t('noItems')}</p>}
    </section>
  )
}

function Record({
  project,
  service,
  incident,
}: {
  project: ProjectDetail
  service: OpsService
  incident: Incident
}) {
  const t = useText(incidentText)
  const { path, session } = useSite()
  const time = useServiceTime()
  const [dialog, setDialog] = useState<Editing>()
  const close = () => setDialog(undefined)
  const open = (form: Editing['form']) => setDialog({ form, incident })
  const transition = useIncidentAction(incident)
  const role = project.members.find((row) => row.id === session.user.id)?.role
  const agent = role === 'project_admin' || role === 'agent'
  const writable = incident.can_respond && incident.state !== 'CLOSED'
  const mayClose = canCloseIncident(incident)
  const reviewed = !!(
    incident.review.timeline ||
    incident.review.lessons ||
    incident.review.no_actions_reason
  )
  return (
    <>
      <section className="svc-panel svc-stack">
        <div className="svc-between">
          <div className="svc-line">
            <span className={'ops-level ops-' + incident.severity}>{incident.severity}</span>
            <span className={'badge' + (['RECOVERED', 'CLOSED'].includes(incident.state) ? ' positive' : '')}>
              {t(incident.state)}
            </span>
          </div>
          <Link className="svc-link" to={path('/i/' + incident.issue.key)}>
            {incident.issue.key}
          </Link>
        </div>
        <h2>{incident.issue.summary}</h2>
        <div className="ops-statistics">
          <div>
            <p className="field-hint">{t('started')}</p>
            <time dateTime={incident.started_at}>{time(incident.started_at)}</time>
          </div>
          <div>
            <p className="field-hint">{t('responder')}</p>
            {incident.acknowledged_by?.name ?? '—'}{' '}
            {incident.acknowledged_at && (
              <time dateTime={incident.acknowledged_at}>{time(incident.acknowledged_at)}</time>
            )}
          </div>
          <div>
            <p className="field-hint">{t('ended')}</p>
            {time(incident.recovered_at)}
          </div>
          <div>
            <p className="field-hint">{t('closed')}</p>
            {time(incident.closed_at)}
          </div>
        </div>
        {writable && (
          <div className="svc-actions">
            {incident.state === 'DETECTED' && (
              <button
                type="button"
                className="button primary"
                disabled={transition.isPending}
                onClick={() => transition.send('ack')}
              >
                <Check size={16} aria-hidden />
                {t('ack')}
              </button>
            )}
            {incident.state === 'ACKNOWLEDGED' && (
              <button
                type="button"
                className="button primary"
                disabled={transition.isPending}
                onClick={() => transition.send('recover')}
              >
                {t('recover')}
              </button>
            )}
            {incident.state === 'RECOVERED' && (
              <button
                type="button"
                className="button primary"
                disabled={!mayClose}
                onClick={() => open('close')}
              >
                {t('closeIncident')}
              </button>
            )}
          </div>
        )}
        {writable && incident.state === 'RECOVERED' && !mayClose && (
          <p className="ops-warning">
            {t(incident.actions.length && incident.review.no_actions_reason ? 'onlyOne' : 'requiredReview')}
          </p>
        )}
        {transition.isError && <Problem reason={transition.error} />}
      </section>
      <div className="svc-grid ops-record">
        <div className="svc-stack">
          <section className="svc-panel svc-stack" aria-label={t('requests')}>
            <h3>{t('requests')}</h3>
            {!incident.requests.length && <p className="field-hint">{t('noItems')}</p>}
            {incident.requests.map((row) =>
              agent ? (
                <Link
                  key={row.id}
                  className="svc-link"
                  to={path('/p/' + project.key + '/queues?request=' + row.id)}
                >
                  {row.key} · {row.summary}
                </Link>
              ) : (
                <p key={row.id}>
                  {row.key} · {row.summary}
                </p>
              ),
            )}
            {writable && agent && (
              <div className="svc-actions">
                <button className="button" type="button" onClick={() => open('requests')}>
                  <Link2 size={16} aria-hidden />
                  {t('linkRequest')}
                </button>
                {!!incident.requests.length && (
                  <button className="button" type="button" onClick={() => open('updates')}>
                    <MessageCircle size={16} aria-hidden />
                    {t('update')}
                  </button>
                )}
              </div>
            )}
          </section>
          <section className="svc-panel svc-stack" aria-label={t('review')}>
            <h3>{t('review')}</h3>
            <div>
              <h4>{t('reviewTimeline')}</h4>
              <p className="ops-pre">{incident.review.timeline || t('noData')}</p>
            </div>
            <div>
              <h4>{t('lessons')}</h4>
              <p className="ops-pre">{incident.review.lessons || t('noData')}</p>
            </div>
            {incident.review.no_actions_reason && (
              <div>
                <h4>{t('noActions')}</h4>
                <p className="ops-pre">{incident.review.no_actions_reason}</p>
              </div>
            )}
            {writable && (
              <button className="button" type="button" onClick={() => open('review')}>
                {t(reviewed ? 'editReview' : 'newReview')}
              </button>
            )}
          </section>
          <section className="svc-panel svc-stack" aria-label={t('actions')}>
            <h3>{t('actions')}</h3>
            {!incident.actions.length && <p className="field-hint">{t('noItems')}</p>}
            {incident.actions.map((row) => (
              <div key={row.id}>
                <Link className="svc-link" to={path('/i/' + row.issue.key)}>
                  {row.issue.key} · {row.issue.summary}
                </Link>
                <p className="field-hint">
                  {row.owner.name} · <DayStamp day={row.due_date} />
                </p>
              </div>
            ))}
            {writable && (
              <button className="button" type="button" onClick={() => open('actions')}>
                <Plus size={16} aria-hidden />
                {t('newAction')}
              </button>
            )}
          </section>
          <section className="svc-panel svc-stack" aria-label={t('problems')}>
            <h3>{t('problems')}</h3>
            {!incident.problems.length && <p className="field-hint">{t('noItems')}</p>}
            {incident.problems.map((row) => (
              <Link className="svc-link" key={row.id} to={path('/i/' + row.key)}>
                {row.key} · {row.summary}
              </Link>
            ))}
            {incident.can_respond && (
              <button className="button" type="button" onClick={() => open('problem')}>
                <Plus size={16} aria-hidden />
                {t('newProblem')}
              </button>
            )}
          </section>
        </div>
        <div className="svc-stack">
          <Escalations incident={incident} />
          <Timeline incident={incident} />
          <section className="svc-panel svc-stack" aria-label={t('groups')}>
            <h3>{t('groups')}</h3>
            {incident.groups.map((row) => (
              <div key={row.id}>
                <strong>
                  {row.severity} · {row.summary}
                </strong>
                <p className="field-hint">
                  {row.fingerprint} · {t('signals')} · {row.event_count} · {time(row.last_at)}
                </p>
              </div>
            ))}
          </section>
        </div>
      </div>
      {dialog &&
        incident.can_respond &&
        (dialog.form === 'problem' ? (
          <ProblemEditor service={service} incident={dialog.incident} close={close} />
        ) : (
          writable && (
            <IncidentActions form={dialog.form} incident={dialog.incident} project={project} close={close} />
          )
        ))}
    </>
  )
}
export default function IncidentDetail({ project, service, id, back }: Props) {
  const t = useText(incidentText)
  const refresh = useInvalidate()
  const route = '/ops/incidents/' + encodeURIComponent(id)
  const row = useServiceQuery<Incident>(route, true, 30000)
  return (
    <div className="svc-stack">
      <div className="svc-between">
        <button type="button" className="button" onClick={back}>
          <ArrowLeft size={16} aria-hidden />
          {t('goList')}
        </button>
        <button
          type="button"
          className="button"
          disabled={row.isFetching}
          onClick={() => void refresh(route)}
        >
          <RefreshCw size={16} aria-hidden />
          {t('refresh')}
        </button>
      </div>
      {row.isError ? (
        <Problem reason={row.error} retry={() => void row.refetch()} />
      ) : row.isPending ? (
        <Loading />
      ) : row.data.service_id !== service.id ? (
        <Problem reason={{ status: 404 }} />
      ) : (
        <Record project={project} service={service} incident={row.data} />
      )}
    </div>
  )
}
