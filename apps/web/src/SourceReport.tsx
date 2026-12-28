import type { SourceReport as Report } from '../../../packages/contracts/src/source-import.js'
import { sourceNames } from './exchange'
import { exchangeText } from './exchange-text'
import { useText } from './locale'
import './styles/exchange.css'

const targets = new Set([
  'type',
  'status',
  'assignee',
  'external_id',
  'parent_external_id',
  'summary',
  'description',
  'labels',
  'due_date',
])
export function SourceReport({ report }: { report: Report }) {
  const t = useText(exchangeText)
  const { source, origin, unmapped_fields, existing, field_report } = report
  return (
    <div className="source-report" role="status">
      <div>
        <strong>{sourceNames[source]}</strong> · {origin}{' '}
        <span>
          {t('existing')} · {existing}
        </span>
      </div>
      {unmapped_fields.length > 0 && (
        <div className="source-excluded">
          <strong>{t('unknown')}</strong>
          <ul>
            {unmapped_fields.map((field) => (
              <li key={field}>{field}</li>
            ))}
          </ul>
        </div>
      )}
      {!!field_report?.length && (
        <details className="source-fields">
          <summary>{t('fieldReport')}</summary>
          <div className="source-fields-scroll">
            <table aria-label={t('fieldReport')}>
              <thead>
                <tr>
                  <th scope="col">{t('sourceField')}</th>
                  <th scope="col">{t('destinationField')}</th>
                  <th scope="col">{t('rows')}</th>
                </tr>
              </thead>
              <tbody>
                {field_report.map(({ field, target, status, count }) => (
                  <tr key={JSON.stringify([field, target, status])}>
                    <th scope="row">{field}</th>
                    <td>
                      {target ? (targets.has(target) ? t(target as keyof typeof exchangeText) : target) : '—'}
                      <small>{t(status)}</small>
                    </td>
                    <td>{count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  )
}
