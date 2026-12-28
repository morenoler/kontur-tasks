import type { SourceReport as Report } from '../../../packages/contracts/src/source-import.js'
import { sourceNames } from './exchange'
import { exchangeText } from './exchange-text'
import { useText } from './locale'
import './styles/exchange.css'

export function SourceReport({ report }: { report: Report }) {
  const t = useText(exchangeText)
  const { source, origin, unmapped_fields, existing } = report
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
    </div>
  )
}
