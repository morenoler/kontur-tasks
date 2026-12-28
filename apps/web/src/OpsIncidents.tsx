import { Check, ChevronRight, RefreshCw, RadioTower, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { OpsService } from '../../../packages/contracts/src/ops-services.js'
import type { AlertGroup, Incident } from '../../../packages/contracts/src/ops-incidents.js'
import { useText } from './locale'
import { incidentText } from './ops-incident-text'
import { useOpsWorkspace } from './ops-workspace'
import { CheckField, useServiceTime } from './service-common'
import { useCommand, useInvalidate } from './work-context'
import { Dialog, Cancel, Submit, Problem, Blank, More, requireConfirmation } from './ui'
import { Loading } from './frame'
import IncidentDetail from './IncidentDetail'

type GroupProps = { group: AlertGroup; close: () => void; open: (id: string) => void }
function StartIncident({ group, close, open }: GroupProps) {
  const t = useText(incidentText)
  const refresh = useInvalidate()
  const start = useCommand<Incident>(async (row) => {
    await refresh('/ops/services/' + row.service_id + '/workspace', '/issues')
    close()
    open(row.id)
  })
  return (
    <Dialog size="small" title={t('openIncident')} onClose={close} busy={start.isPending}>
      <form
        className="dialog-form svc-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (!start.isPending)
            start.mutate({
              path: '/ops/alert-groups/' + group.id + '/incidents',
              options: { method: 'POST', version: group.version, body: {} },
            })
        }}
      >
        <strong>
          {group.severity} · {group.summary}
        </strong>
        <p>{t('openHint')}</p>
        {start.isError && <Problem reason={start.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={start.isPending} />
          <Submit busy={start.isPending}>{t('open')}</Submit>
        </footer>
      </form>
    </Dialog>
  )
}

type ListProps = { service: OpsService; open: (id?: string) => void }
function IncidentList({ service, open }: ListProps) {
  const t = useText(incidentText)
  const time = useServiceTime()
  const [closed, setClosed] = useState(false)
  const [start, setStart] = useState<AlertGroup>()
  const incidents = useOpsWorkspace(service.id, 'incidents', closed)
  const groups = useOpsWorkspace(service.id, 'groups', closed)
  return (
    <div className="svc-stack">
      <div className="svc-between">
        <span className="field-hint">{t('live')}</span>
        <div className="svc-line">
          <CheckField label={t('includeClosed')} checked={closed} onChange={setClosed} />
          <button
            className="button"
            type="button"
            disabled={incidents.isFetching || groups.isFetching}
            onClick={() => {
              void incidents.refetch()
              void groups.refetch()
            }}
          >
            <RefreshCw size={15} aria-hidden />
            {t('refresh')}
          </button>
        </div>
      </div>
      <div className="svc-grid">
        <section className="svc-stack" aria-label={t('incidents')}>
          <h3>{t('incidents')}</h3>
          {incidents.isError ? (
            <Problem reason={incidents.error} retry={() => void incidents.refetch()} />
          ) : incidents.isPending ? (
            <Loading />
          ) : !incidents.items.length ? (
            <Blank icon={TriangleAlert} title={t('noIncidents')} />
          ) : (
            incidents.items.map((row) => (
              <button
                type="button"
                key={row.id}
                className="svc-panel svc-stack ops-incident"
                onClick={() => open(row.id)}
              >
                <span className="svc-between">
                  <span className={'ops-level ops-' + row.severity}>{row.severity}</span>
                  <span className="badge">{t(row.state)}</span>
                </span>
                <strong>
                  {row.issue.key} · {row.issue.summary}
                </strong>
                <span className="svc-between">
                  <span className="field-hint">
                    {time(row.started_at)} {row.acknowledged_by ? ' · ' + row.acknowledged_by.name : ''}
                  </span>
                  <ChevronRight size={17} aria-hidden />
                </span>
              </button>
            ))
          )}
          <More list={incidents} />
        </section>
        <section className="svc-stack" aria-label={t('groups')}>
          <h3>{t('groups')}</h3>
          {groups.isError ? (
            <Problem reason={groups.error} retry={() => void groups.refetch()} />
          ) : groups.isPending ? (
            <Loading />
          ) : !groups.items.length ? (
            <Blank icon={RadioTower} title={t('noGroups')} />
          ) : (
            groups.items.map((row) => (
              <article key={row.id} className="svc-panel svc-stack">
                <div className="svc-between">
                  <span className={'ops-level ops-' + row.severity}>{row.severity}</span>
                  <span className={'badge' + (row.recovered_at ? ' positive' : '')}>
                    {row.recovered_at && <Check size={14} aria-hidden />}
                    {t(row.recovered_at ? 'recovery' : 'failure')}
                  </span>
                </div>
                <div>
                  <strong>{row.summary}</strong>
                  <p className="field-hint">
                    {row.fingerprint} · {t('signals')} · {row.event_count}
                  </p>
                </div>
                <dl className="ops-facts">
                  <dt>{t('firstSignal')}</dt>
                  <dd>{time(row.first_at)}</dd>
                  <dt>{t('lastSignal')}</dt>
                  <dd>{time(row.last_at)}</dd>
                  {row.recovered_at && (
                    <>
                      <dt>{t('recovery')}</dt>
                      <dd>{time(row.recovered_at)}</dd>
                    </>
                  )}
                </dl>
                {row.incident_id ? (
                  <button type="button" className="button" onClick={() => open(row.incident_id ?? undefined)}>
                    {t('goIncident')} <ChevronRight size={15} aria-hidden />
                  </button>
                ) : (
                  !row.recovered_at &&
                  groups.canRespond && (
                    <button type="button" className="button primary" onClick={() => setStart(row)}>
                      {t('openIncident')}
                    </button>
                  )
                )}
              </article>
            ))
          )}
          <More list={groups} />
        </section>
      </div>
      {groups.canRespond && start && (
        <StartIncident group={start} close={() => setStart(undefined)} open={open} />
      )}
    </div>
  )
}
export default function OpsIncidents({
  project,
  service,
  incident,
  open,
}: ListProps & { project: ProjectDetail; incident: string | null }) {
  if (incident)
    return (
      <IncidentDetail key={incident} project={project} service={service} id={incident} back={() => open()} />
    )
  return <IncidentList service={service} open={open} />
}
