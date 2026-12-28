import { ChartColumn, RotateCw } from 'lucide-react'
import { useState } from 'react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type {
  ServiceMetrics,
  ServiceReport,
  ServiceReportQuery,
} from '../../../packages/contracts/src/service-knowledge.js'
import type { ServiceQueue } from '../../../packages/contracts/src/service-queues.js'
import { useLocale, useText } from './locale'
import { Problem, More, Submit } from './ui'
import { Loading } from './frame'
import { InputField, SelectField, useServiceQuery } from './service-common'
import { reportText } from './service-settings-text'
import { serviceText } from './service-text'
import { usePages, useSite } from './work-context'
import { addDays, localDay } from './view-dates'
import './styles/service-settings.css'

const columns = ['open', 'score', 'responses', 'views', 'votes', 'positive', 'first', 'resolution'] as const
const dimensions = ['QUEUE', 'AGENT', 'DATE'] as const
type Column = (typeof columns)[number]
function Breakdown({ report }: { report: ServiceReport }) {
  const t = useText(reportText),
    { locale } = useLocale()
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })
  const fraction = (v: number | null) => (v === null ? t('unavailable') : percent.format(v))
  function metric(m: ServiceMetrics, col: Column) {
    switch (col) {
      case 'open':
        return m.open
      case 'score':
        return m.average_rating === null ? t('unavailable') : decimal.format(m.average_rating) + ' / 5'
      case 'responses':
        return m.responses
      case 'views':
        return m.article_opens
      case 'votes':
        return m.article_ratings
      case 'positive':
        return fraction(m.article_positive_ratio)
      case 'first':
      case 'resolution': {
        const { completed, timely, ratio } = m.sla[col === 'first' ? 'FIRST_RESPONSE' : 'RESOLUTION']
        return (
          <>
            {fraction(ratio)}
            {completed > 0 && (
              <small className="svc-unit">
                {timely} / {completed}
              </small>
            )}
          </>
        )
      }
    }
  }
  return (
    <section className="svc-stack svc-report">
      <div className="svc-between">
        <h3>{t('total')}</h3>
        <span className="small muted">
          {date.format(new Date(report.from))} — {date.format(new Date(report.to))} · {report.timezone}
        </span>
      </div>
      <dl className="svc-counts">
        {columns.map((col) => (
          <div key={col}>
            <dt>{t(col)}</dt>
            <dd>{metric(report.total, col)}</dd>
          </div>
        ))}
      </dl>
      <div className="svc-scroll" role="region" aria-label={t(report.group_by)} tabIndex={0}>
        <table className="svc-table svc-report-table" aria-label={t(report.group_by)}>
          <thead>
            <tr>
              <th className="svc-heading" scope="col">
                {t(report.group_by)}
              </th>
              {columns.map((col) => (
                <th key={col} scope="col">
                  {t(col)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.groups.map((row) => (
              <tr key={row.id ?? 'missing'}>
                <th className="svc-heading" scope="row">
                  {report.group_by === 'DATE' ? date.format(new Date(row.label)) : row.label}
                </th>
                {columns.map((col) => (
                  <td key={col} data-label={t(col)}>
                    <span className="svc-value">{metric(row.metrics, col)}</span>
                  </td>
                ))}
              </tr>
            ))}
            {!report.groups.length && (
              <tr>
                <td colSpan={columns.length + 1}>{t('unavailable')}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="small muted">
        {t('description')} {report.group_by === 'QUEUE' && t('overlap')}
      </p>
    </section>
  )
}

export default function ServiceReports({ project }: { project: ProjectDetail }) {
  const { session } = useSite()
  const t = useText(reportText),
    shared = useText(serviceText)
  const [values, set] = useState<Required<ServiceReportQuery>>(() => {
    const to = localDay(session.user.timezone)
    return { from: addDays(to, -29), to, agent_id: '', queue_id: '', group_by: 'QUEUE' }
  })
  const [applied, apply] = useState(values)
  function change(patch: Partial<ServiceReportQuery>) {
    set({ ...values, ...patch })
  }
  const queues = usePages<ServiceQueue>('/service/queues?project_id=' + project.id + '&limit=100')
  const params = new URLSearchParams({ from: applied.from, to: applied.to, group_by: applied.group_by })
  if (applied.agent_id) params.set('agent_id', applied.agent_id)
  if (applied.queue_id) params.set('queue_id', applied.queue_id)
  const report = useServiceQuery<ServiceReport>('/service/projects/' + project.id + '/reports?' + params)
  const valid = !!(values.from && values.to && values.from <= values.to)
  return (
    <div className="svc-stack">
      <header className="svc-between">
        <h2>{shared('reports')}</h2>
        <button
          type="button"
          className="button plain"
          disabled={report.isFetching}
          onClick={() => void report.refetch()}
        >
          <RotateCw size={16} aria-hidden />
          {shared('reload')}
        </button>
      </header>
      <form
        className="svc-stack svc-panel"
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid || report.isFetching) return
          if (values === applied) void report.refetch()
          else apply(values)
        }}
      >
        <div className="svc-line">
          <InputField
            label={t('from')}
            value={values.from}
            type="date"
            onChange={(from) => change({ from })}
            required
          />
          <InputField
            label={t('to')}
            value={values.to}
            type="date"
            onChange={(to) => change({ to })}
            required
          />
          <SelectField
            label={t('group')}
            value={values.group_by}
            onChange={(v) => change({ group_by: dimensions.find((d) => d === v) ?? 'QUEUE' })}
          >
            {dimensions.map((key) => (
              <option key={key} value={key}>
                {t(key)}
              </option>
            ))}
          </SelectField>
        </div>
        {!valid && (
          <span className="field-error" role="alert">
            {t('invalid')}
          </span>
        )}
        <div className="svc-line">
          <SelectField
            label={t('queue')}
            value={values.queue_id}
            onChange={(queue_id) => change({ queue_id })}
          >
            <option value="">{t('allQueues')}</option>
            {queues.items.map((q) => (
              <option key={q.id} value={q.id}>
                {q.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={t('agent')}
            value={values.agent_id}
            onChange={(agent_id) => change({ agent_id })}
          >
            <option value="">{t('allAgents')}</option>
            {project.members
              .filter((m) => m.assignable)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
          </SelectField>
        </div>
        {queues.isError && <Problem reason={queues.error} retry={() => void queues.refetch()} />}
        <More list={queues} />
        <Submit busy={report.isFetching} disabled={!valid} icon={ChartColumn}>
          {t('apply')}
        </Submit>
      </form>
      {report.isError ? (
        <Problem reason={report.error} retry={() => void report.refetch()} />
      ) : report.isPending ? (
        <Loading />
      ) : (
        <Breakdown report={report.data} />
      )}
    </div>
  )
}
