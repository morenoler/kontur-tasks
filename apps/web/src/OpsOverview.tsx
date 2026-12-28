import { Link } from 'react-router-dom'
import { ArrowRight, CircleDot } from 'lucide-react'
import type { OpsService } from '../../../packages/contracts/src/ops-services.js'
import { opsText } from './ops-text'
import { opsHref } from './ops-model'
import { useText } from './locale'
import { useProjects } from './project-context'
import { usePages, useSite } from './work-context'
import { More, Problem } from './ui'
import { Loading } from './frame'
import { ResponderCard } from './OpsDuty'

export function Level({ service }: { service: OpsService }) {
  const t = useText(opsText)
  return (
    <span className={'ops-level ops-level-' + service.criticality}>
      <CircleDot aria-hidden size={14} />
      {t(service.criticality)}
    </span>
  )
}

function Relations({ service, impact = false }: { service: OpsService; impact?: boolean }) {
  const t = useText(opsText)
  const { path } = useSite()
  const projects = useProjects()
  const source = impact ? '/ops/services/' + service.id + '/impact?limit=100' : '/ops/services?limit=100'
  const rows = usePages<OpsService>(source)
  const visible = rows.items.filter(
    (row) => row.id !== service.id && (impact || service.dependency_ids.includes(row.id)),
  )
  const name = t(impact ? 'impact' : 'dependencies')
  return (
    <section className="svc-panel svc-stack" aria-label={name}>
      <h3>{name}</h3>
      {impact && <p className="field-hint">{t('impactHint')}</p>}
      {rows.isError ? (
        <Problem reason={rows.error} retry={() => void rows.refetch()} />
      ) : rows.isPending ? (
        <Loading />
      ) : (
        <>
          {!visible.length && !rows.hasNextPage && (
            <p className="field-hint">{t(impact ? 'none' : 'noDependencies')}</p>
          )}
          <div>
            {visible.map((row) => {
              const project = projects.items.find((p) => p.id === row.project_id)
              return (
                <div key={row.id} className="svc-row svc-between">
                  <div>
                    {project ? (
                      <Link className="svc-link ops-link" to={path(opsHref(project.key, row.id, 'overview'))}>
                        <b>
                          {project.key} · {row.name}
                        </b>{' '}
                        <ArrowRight size={14} aria-hidden />
                      </Link>
                    ) : (
                      <strong>{row.name}</strong>
                    )}
                    <p className="field-hint">
                      {row.team_name} · {row.owner_name}
                    </p>
                  </div>
                  <Level service={row} />
                </div>
              )
            })}
          </div>
          <More list={rows} />
        </>
      )}
    </section>
  )
}

export default function OpsOverview({ service }: { service: OpsService }) {
  const t = useText(opsText)
  return (
    <div className="svc-stack">
      <div className="svc-grid">
        <section className="svc-panel svc-stack">
          <div className="svc-between">
            <h3>{service.name}</h3>
            <Level service={service} />
          </div>
          <dl className="ops-facts">
            <dt>{t('owner')}</dt>
            <dd>{service.owner_name}</dd>
            <dt>{t('team')}</dt>
            <dd>{service.team_name}</dd>
            <dt>{t('standby')}</dt>
            <dd>{service.backup_name}</dd>
            <dt>{t('timeBackup')}</dt>
            <dd>{service.escalation.backup_after_seconds}</dd>
            <dt>{t('timeOwner')}</dt>
            <dd>{service.escalation.owner_after_seconds}</dd>
          </dl>
        </section>
        <ResponderCard service={service} />
      </div>
      <div className="svc-grid">
        <Relations service={service} impact />
        {service.dependency_ids.length > 0 ? (
          <Relations service={service} />
        ) : (
          <section className="svc-panel svc-stack">
            <h3>{t('dependencies')}</h3>
            <p className="field-hint">{t('noDependencies')}</p>
          </section>
        )}
      </div>
    </div>
  )
}
