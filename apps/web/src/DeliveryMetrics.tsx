import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChartNoAxesCombined } from 'lucide-react'
import type {
  DeliveryQuery,
  DeliveryMetrics as Metrics,
} from '../../../packages/contracts/src/development.js'
import { useLocale, useText } from './locale'
import { useSite } from './work-context'
import { Dialog, Cancel, Submit, Problem } from './ui'
import { deliveryText } from './delivery-text'
import { leadTime } from './delivery-model'
import { localDay, addDays } from './view-dates'
import './styles/delivery.css'

function Results({ result }: { result: Metrics }) {
  const t = useText(deliveryText),
    { locale } = useLocale()
  const median = leadTime(result.median_seconds, locale)
  return (
    <section className="delivery-summary" aria-live="polite">
      <dl>
        <div>
          <dt>{t('deployments')}</dt>
          <dd>{result.deployments.toLocaleString(locale)}</dd>
        </div>
        <div>
          <dt>{t('frequency')}</dt>
          <dd>{result.frequency_per_week.toLocaleString(locale, { maximumFractionDigits: 2 })}</dd>
        </div>
        <div>
          <dt>{t('median')}</dt>
          <dd>{median ? median.value + ' ' + t(median.unit) : '—'}</dd>
        </div>
      </dl>
      <div className="delivery-row">
        <span>
          {t('delivered')} · {result.delivered.toLocaleString(locale)}
        </span>
        <span>
          {t('omitted')} · {result.omitted.toLocaleString(locale)}
        </span>
      </div>
      <p className="small muted">{t('hint')}</p>
    </section>
  )
}

export default function DeliveryMetrics({ project, close }: { project: string; close: () => void }) {
  const t = useText(deliveryText)
  const { session, api, key } = useSite()
  const timezone = session.user.timezone,
    today = localDay(timezone)
  const [from, start] = useState(addDays(today, -13)),
    [to, end] = useState(addDays(today, 1))
  const [service, select] = useState(''),
    [environment, choose] = useState('production')
  const [query, run] = useState<DeliveryQuery | null>(null)
  const invalid = !!from && !!to && from >= to
  const params = { service: service.trim(), environment: environment.trim(), from, to }
  const ready = !!params.service && !!params.environment && !!from && !!to && !invalid
  const url = '/projects/' + project + '/delivery-metrics?' + new URLSearchParams(query ?? {}).toString()
  const report = useQuery({
    queryKey: [...key, url],
    enabled: !!query,
    queryFn: ({ signal }) => api.request<Metrics>(url, { signal }),
    retry: false,
  })
  return (
    <Dialog size="wide" title={t('metrics')} onClose={close}>
      <form
        className="dialog-form delivery-form"
        onChange={() => run(null)}
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || report.isFetching) return
          if (query) void report.refetch()
          else run(params)
        }}
      >
        <div className="grid-pair">
          <label className="field">
            {t('service')}
            <input
              data-focus
              className="control"
              required
              maxLength={255}
              value={service}
              placeholder="checkout"
              onChange={(event) => select(event.target.value)}
            />
          </label>
          <label className="field">
            {t('environment')}
            <input
              className="control"
              required
              maxLength={255}
              value={environment}
              onChange={(event) => choose(event.target.value)}
            />
          </label>
          <label className="field">
            {t('from')}
            <input
              className="control"
              type="date"
              required
              value={from}
              onChange={(event) => start(event.target.value)}
            />
          </label>
          <label className="field">
            {t('to')}
            <input
              className="control"
              type="date"
              required
              value={to}
              aria-invalid={invalid}
              onChange={(event) => end(event.target.value)}
            />
          </label>
        </div>
        <span className="small muted">{timezone}</span>
        {invalid && (
          <p className="field-error" role="alert">
            {t('badRange')}
          </p>
        )}
        {query && report.isError && <Problem reason={report.error} retry={() => void report.refetch()} />}
        {query && report.isSuccess && <Results result={report.data} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} />
          <Submit busy={report.isFetching} disabled={!ready} icon={ChartNoAxesCombined}>
            {t('run')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
