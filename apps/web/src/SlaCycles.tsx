import { Clock3 } from 'lucide-react'
import type { SlaCycle, SlaHistory } from '../../../packages/contracts/src/service-queues.js'
import { useLocale, useText } from './locale'
import { Loading } from './frame'
import { Problem } from './ui'
import { useServiceQuery, useServiceTime } from './service-common'
import { formatBudget } from './queue-model'
import { queueText } from './queue-text'

export function Budget({ cycle }: { cycle?: SlaCycle }) {
  const { locale } = useLocale()
  const t = useText(queueText)
  const time = useServiceTime()
  if (!cycle) return <>—</>
  const deadline = cycle.state !== 'PAUSED' && cycle.due_at ? time(cycle.due_at) : undefined
  return (
    <span
      className={'svc-budget ' + (cycle.breached ? 'breached' : cycle.state.toLowerCase())}
      title={deadline}
    >
      <Clock3 size={14} aria-hidden />
      <span>{formatBudget(cycle.remaining_seconds, locale)}</span>
      <small>
        {t(cycle.state)}
        {cycle.breached ? ' · ' + t('BREACHED') : ''}
      </small>
    </span>
  )
}

export function SlaCycles({ id }: { id: string }) {
  const list = useServiceQuery<SlaHistory>('/service/requests/' + id + '/sla', true, 30000)
  const { locale } = useLocale()
  const t = useText(queueText)
  const time = useServiceTime()
  if (list.isError) return <Problem reason={list.error} retry={() => void list.refetch()} />
  if (list.isPending) return <Loading />
  return (
    <section className="svc-stack">
      <h3>{t('history')}</h3>
      {!list.data.cycles.length && <p className="muted">{t('emptySla')}</p>}
      {list.data.cycles.map((cycle) => (
        <details className="svc-panel" key={cycle.id}>
          <summary>
            <strong>
              {t(cycle.metric)} · {t('cycle')} {cycle.cycle_no}
            </strong>{' '}
            <Budget cycle={cycle} />
          </summary>
          <dl className="profile-data">
            <dt>{t('version')}</dt>
            <dd>{cycle.policy_version}</dd>
            <dt>{t('calendar')}</dt>
            <dd>{cycle.calendar}</dd>
            <dt>{t('target')}</dt>
            <dd>{formatBudget(cycle.target_seconds, locale)}</dd>
            <dt>{t('elapsed')}</dt>
            <dd>{formatBudget(cycle.elapsed_seconds, locale)}</dd>
            <dt>{t('remaining')}</dt>
            <dd>{formatBudget(cycle.remaining_seconds, locale)}</dd>
            <dt>{t('started')}</dt>
            <dd>{time(cycle.started_at)}</dd>
            {cycle.due_at && cycle.state !== 'PAUSED' && (
              <>
                <dt>{t('due')}</dt>
                <dd>{time(cycle.due_at)}</dd>
              </>
            )}
            {cycle.breached_at && (
              <>
                <dt>{t('breach')}</dt>
                <dd>{time(cycle.breached_at)}</dd>
              </>
            )}
            {cycle.finished_at && (
              <>
                <dt>{t('finished')}</dt>
                <dd>{time(cycle.finished_at)}</dd>
              </>
            )}
          </dl>
        </details>
      ))}
    </section>
  )
}
