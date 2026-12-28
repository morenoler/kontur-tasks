import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, ChevronLeft, ChevronRight } from 'lucide-react'
import type { AssetSchema, AssetInput } from '../../../packages/contracts/src/assets.js'
import type { AssetReceipt, AssetPlan } from '../../../packages/contracts/src/asset-imports.js'
import type { Accepted } from '../../../packages/contracts/src/jobs.js'
import { useText } from './locale'
import { useSite, useCommand, useInvalidate } from './work-context'
import { Problem, Dialog, Submit } from './ui'
import { Loading } from './frame'
import { useServiceQuery, useServiceTime, CheckField } from './service-common'
import { useAssetStatus } from './AssetFields'
import { assetText } from './asset-text'
import { transferText, transferErrors } from './asset-transfer-text'

function fields(input: AssetInput | null): Record<string, unknown> {
  if (!input) return {}
  return {
    asset_key: input.asset_key,
    status: input.status,
    owner_id: input.owner_id,
    ...Object.fromEntries(Object.entries(input.attributes).map(([field, value]) => ['attr.' + field, value])),
  }
}

function Row({ schema, row }: { schema: AssetSchema; row: AssetPlan['data'][number] }) {
  const t = useText(transferText),
    message = useText(transferErrors),
    a = useText(assetText),
    status = useAssetStatus()
  const p = row.preview,
    issue = row.error_code
  const error =
    issue && Object.hasOwn(transferErrors, issue) ? message(issue as keyof typeof transferErrors) : issue
  const action = p?.action ?? row.state
  const before = fields(p?.before ?? null),
    after = fields(p?.after ?? null)
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => before[key] !== after[key],
  )
  const type = schema.types.find((v) => v.id === (p?.after ?? p?.before)?.type_id)
  function label(key: string) {
    if (key === 'asset_key' || key === 'status' || key === 'owner_id') return t(key)
    if (key === 'external_id') return t('external')
    return type?.attributes.find((field) => field.key === key || 'attr.' + field.key === key)?.name ?? key
  }
  function display(key: string, value: unknown) {
    if (value === undefined || value === null) return '—'
    if (typeof value === 'boolean') return a(value ? 'yes' : 'no')
    if (key === 'status') return status(String(value))
    return String(value)
  }
  return (
    <article className="transfer-card">
      <div className="svc-between">
        <strong>
          #{row.row_number} {p?.after?.asset_key ?? p?.before?.asset_key ?? p?.external_id}
        </strong>
        <span
          className={
            'badge ' + (issue && issue !== 'UNCHANGED' ? 'amber' : action === 'SUCCEEDED' ? 'positive' : '')
          }
        >
          {t(action)}
        </span>
      </div>
      {p && (
        <div className="svc-line small muted">
          {p.external_id && (
            <span>
              {t('external')} · {p.external_id}
            </span>
          )}
          {p.serial_number && (
            <span>
              {a('serial')} · {p.serial_number}
            </span>
          )}
          <span>{t(p.match)}</span>
        </div>
      )}
      {error && issue !== 'UNCHANGED' && <p className="note warning">{error}</p>}
      {p && !!p.normalized.length && (
        <div className="transfer-normalized">
          <strong className="small">{t('normalized')}</strong>
          {p.normalized.map((item) => (
            <div key={item.field} className="small">
              {label(item.field)} · <span className="svc-text">{item.input || '—'}</span> →{' '}
              <b>{item.output || '—'}</b>
            </div>
          ))}
        </div>
      )}
      {p?.after && !!keys.length && (
        <table className="transfer-diff">
          <thead>
            <tr>
              <th>{t('changes')}</th>
              <th>{t('before')}</th>
              <th>{t('after')}</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((key) => (
              <tr key={key}>
                <th scope="row">{label(key)}</th>
                <td>{display(key, before[key])}</td>
                <td>{display(key, after[key])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </article>
  )
}

type Props = {
  schema: AssetSchema
  receipt: AssetReceipt
  reload: () => void
  close: () => void
  revise?: () => void
}
export default function AssetTransferPlan({ schema, receipt, reload, close, revise }: Props) {
  const t = useText(transferText),
    when = useServiceTime(),
    { path } = useSite(),
    refresh = useInvalidate()
  const [history, pages] = useState<string[]>([]),
    [checked, confirm] = useState(false)
  const [working, run] = useState(receipt.state === 'EXECUTING')
  const notified = useRef(false)
  const cursor = history.at(-1),
    url =
      '/assets/transfers/' +
      receipt.id +
      '?limit=20' +
      (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
  const current = useServiceQuery<AssetPlan>(url, true, working ? 1500 : 15000)
  const plan = current.isSuccess ? current.data : undefined
  const apply = useCommand<Accepted>(async () => {
    run(true)
    await refresh('/assets/transfers', '/jobs')
  })
  useEffect(() => {
    if (working && plan && ['FINISHED', 'CANCELLED'].includes(plan.state) && !notified.current) {
      notified.current = true
      reload()
    }
  }, [working, plan, reload])
  const draft = plan?.state === 'PREVIEW' && !working
  const title = t(
    draft
      ? 'planned'
      : plan?.state === 'EXECUTING' || (working && plan?.state === 'PREVIEW')
        ? 'execution'
        : 'finished',
  )
  const valid = draft && !!plan.pending && Date.parse(plan.expires_at) > Date.now()
  return (
    <Dialog size="wide" title={title} onClose={close} busy={apply.isPending}>
      <div className="dialog-form svc-form svc-stack transfer-panel">
        {current.isError ? (
          <Problem reason={current.error} retry={() => void current.refetch()} />
        ) : !plan ? (
          <Loading />
        ) : (
          <>
            <div className="svc-between">
              <strong>
                {schema.name} · {t('rows')} {plan.total}
              </strong>
              <span className="badge">{t(plan.state)}</span>
            </div>
            <div className="transfer-metrics">
              {(draft
                ? ([
                    ['CREATE', plan.create],
                    ['UPDATE', plan.update],
                    ['LINK', plan.link],
                    ['UNCHANGED', plan.unchanged],
                    ['CONFLICT', plan.conflicts],
                  ] as const)
                : ([
                    ['PENDING', plan.pending],
                    ['SUCCEEDED', plan.succeeded],
                    ['FAILED', plan.failed],
                    ['SKIPPED', plan.skipped],
                  ] as const)
              ).map(([key, count]) => (
                <div key={key}>
                  <span>{t(key)}</span>
                  <strong>{count}</strong>
                </div>
              ))}
            </div>
            {!!plan.unmapped.length && (
              <p className="small">
                {t('unmapped')} · {plan.unmapped.join(', ')}
              </p>
            )}
            {draft && plan.conflicts > 0 && <p className="note warning">{t('submitHint')}</p>}
            {draft && !plan.pending && !plan.conflicts && (
              <p className="note" role="status">
                {t('clean')}
              </p>
            )}
            {plan.data.map((row) => (
              <Row key={row.row_number} schema={schema} row={row} />
            ))}
            {(plan.next_cursor || history.length > 0) && (
              <nav className="svc-actions">
                <button
                  type="button"
                  className="button"
                  disabled={!history.length}
                  onClick={() => pages(history.slice(0, -1))}
                >
                  <ChevronLeft size={16} aria-hidden />
                  {t('back')}
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={!plan.next_cursor}
                  onClick={() => pages([...history, plan.next_cursor!])}
                >
                  {t('next')}
                  <ChevronRight size={16} aria-hidden />
                </button>
              </nav>
            )}
            {draft && (
              <div className="svc-stack">
                {plan.pending > 0 && (
                  <form
                    className="svc-stack"
                    onSubmit={(event) => {
                      event.preventDefault()
                      if (!valid || !checked || apply.isPending) return
                      apply.mutate({
                        path: '/batches/' + plan.id + '/execute',
                        options: { method: 'POST', version: plan.version, body: { confirm: true } },
                      })
                    }}
                  >
                    <span className="small muted">
                      {t('expires')} · {when(plan.expires_at)}
                    </span>
                    <CheckField
                      checked={checked}
                      label={t('confirm') + ' · ' + plan.pending}
                      onChange={confirm}
                      disabled={!valid}
                    />
                    {apply.isError && <Problem reason={apply.error} />}
                    <Submit busy={apply.isPending} disabled={!valid || !checked} icon={Check}>
                      {t('submit')}
                    </Submit>
                  </form>
                )}
                {revise && (
                  <button type="button" className="button" disabled={apply.isPending} onClick={revise}>
                    {t('newPreview')}
                  </button>
                )}
              </div>
            )}
            {plan.job_id && <Link to={path('/jobs')}>{t('jobs')}</Link>}
          </>
        )}
        <footer className="dialog-actions">
          <button type="button" className="button" disabled={apply.isPending} onClick={close}>
            {t('close')}
          </button>
        </footer>
      </div>
    </Dialog>
  )
}
