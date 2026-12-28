import type { PersonalAssetLoan } from '../../../packages/contracts/src/assets.js'
import { usePages } from './work-context'
import { useServiceTime } from './service-common'
import { useText } from './locale'
import { assetText } from './asset-text'
import { More, Problem } from './ui'

export function PortalLoans({ route }: { route: string }) {
  const t = useText(assetText)
  const time = useServiceTime()
  const rows = usePages<PersonalAssetLoan>(route + '/loans?limit=30', true, () => 30000)
  if (rows.isError) {
    const status = (rows.error as { status?: number }).status
    if (status === 403 || status === 404) return null
    return <Problem reason={rows.error} retry={() => void rows.refetch()} />
  }
  if (!rows.items.length) return null
  return (
    <section className="svc-stack svc-panel" aria-label={t('loanList')}>
      <h2>{t('loanList')}</h2>
      {rows.items.map((row, index) => (
        <div key={index}>
          <strong>
            {row.asset_key} · {row.type_name}
          </strong>
          <p className="field-hint">
            {t('issuedAt')} · {time(row.created_at)}
          </p>
          {row.returned_at && (
            <p className="field-hint">
              {t('returnedAt')} · {time(row.returned_at)}
            </p>
          )}
        </div>
      ))}
      <More list={rows} />
    </section>
  )
}
