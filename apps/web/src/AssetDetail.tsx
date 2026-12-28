import { ArrowLeft, HandCoins, Pencil, RefreshCw, Undo2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type {
  Asset,
  AssetSummary,
  AssetSchema,
  AssetAttribute,
  AssetScalar,
  AssetHistory,
} from '../../../packages/contracts/src/assets.js'
import { assetText } from './asset-text'
import { common, useText } from './locale'
import { useServiceQuery, useServiceTime } from './service-common'
import { useInvalidate, usePages, useSite } from './work-context'
import { AssetStatus, useAssetStatus } from './AssetFields'
import AssetEditor from './AssetEditor'
import AssetLoan from './AssetLoan'
import AssetGraph from './AssetGraph'
import { Loading } from './frame'
import { More, Problem } from './ui'

type Props = { schema: AssetSchema; assetId: string; open: (asset: AssetSummary) => void; back: () => void }
function DetailSlice<T>({
  path,
  initial,
  render,
}: {
  path: string
  initial: { data: T[]; has_more: boolean }
  render: (row: T) => ReactNode
}) {
  const t = useText(assetText),
    base = useText(common)
  const [more, setMore] = useState(false)
  const rows = usePages<T>(path + '?limit=100', more)
  if (more && rows.isError) return <Problem reason={rows.error} retry={() => void rows.refetch()} />
  const items = more && rows.isSuccess ? rows.items : initial.data
  return (
    <>
      {items.length ? items.map(render) : <p className="field-hint">{t('none')}</p>}
      {more ? (
        rows.isPending ? (
          <Loading />
        ) : (
          <More list={rows} />
        )
      ) : (
        initial.has_more && (
          <button type="button" className="button" onClick={() => setMore(true)}>
            {base('more')}
          </button>
        )
      )}
    </>
  )
}

function ObjectValue({ id, open }: { id: string; open: Props['open'] }) {
  const t = useText(assetText)
  const detail = useServiceQuery<Asset>('/assets/' + encodeURIComponent(id))
  if (detail.isError) return t('unavailable')
  if (detail.isPending) return '…'
  return (
    <button type="button" className="svc-link" onClick={() => open(detail.data)}>
      {detail.data.asset_key}
    </button>
  )
}
function AttributeValue({
  field,
  value,
  schemaId,
  open,
}: {
  field: AssetAttribute
  value: AssetScalar | undefined
  schemaId: string
  open: Props['open']
}) {
  const t = useText(assetText)
  const user = field.kind === 'USER' && typeof value === 'string'
  const users = usePages<{ id: string; name: string }>(
    '/asset-schemas/' + schemaId + '/users?limit=100',
    user,
  )
  if (value === undefined) return '—'
  if (typeof value === 'boolean') return t(value ? 'yes' : 'no')
  if (field.kind === 'OBJECT' && typeof value === 'string') return <ObjectValue id={value} open={open} />
  if (user) {
    if (users.isError) return t('unavailable')
    const row = users.items.find((item) => item.id === value)
    return row ? (
      row.name
    ) : (
      <>
        {users.isPending ? '…' : value}
        <More list={users} />
      </>
    )
  }
  return String(value)
}
function Revision({ row, asset, schema }: { row: AssetHistory; asset: Asset; schema: AssetSchema }) {
  const t = useText(assetText)
  const time = useServiceTime()
  const status = useAssetStatus()
  const type = schema.types.find((item) => item.id === asset.type_id)
  function label(key: string) {
    switch (key) {
      case 'asset_key':
        return t('key')
      case 'type_id':
        return t('type')
      case 'owner_id':
        return t('owner')
      case 'status':
        return t('state')
      default:
        return type?.attributes.find((field) => 'attr.' + field.key === key || field.key === key)?.name ?? key
    }
  }
  function print(key: string, value: AssetScalar | null) {
    if (value === null) return '—'
    if (typeof value === 'boolean') return t(value ? 'yes' : 'no')
    if (key === 'status') return status(String(value))
    if (key === 'type_id') return schema.types.find((type) => type.id === value)?.name ?? String(value)
    if (key === 'owner_id' && value === asset.owner_id) return asset.owner_name ?? t('unavailable')
    return String(value)
  }
  return (
    <div className="svc-row asset-revision">
      <div className="svc-between">
        <strong>
          {t(row.action)} · {row.actor.name}
        </strong>
        <time className="field-hint" dateTime={row.created_at}>
          {time(row.created_at)}
        </time>
      </div>
      {row.changes.map((change, index) => (
        <div key={index} className="asset-change">
          <span>{label(change.key)}</span>
          <span>
            {print(change.key, change.before)} → {print(change.key, change.after)}
          </span>
        </div>
      ))}
    </div>
  )
}

function Details({ schema, asset, open }: { schema: AssetSchema; asset: Asset; open: Props['open'] }) {
  const t = useText(assetText)
  const { path } = useSite()
  const time = useServiceTime()
  const [dialog, setDialog] = useState<{ kind: 'edit' | 'loan'; asset: Asset }>()
  const close = () => setDialog(undefined)
  const type = schema.types.find((item) => item.id === asset.type_id)
  const fields = type?.attributes.filter((field) => asset.can_write || !field.restricted) ?? []
  const loanable = asset.status === 'AVAILABLE' && type?.statuses.includes('ASSIGNED')
  const mayWrite = asset.can_write && schema.can_write
  return (
    <>
      <div className="svc-between">
        <div className="svc-line">
          <h2>{asset.asset_key}</h2>
          <AssetStatus status={asset.status} />
        </div>
        {mayWrite && (
          <div className="svc-actions">
            <button className="button" type="button" onClick={() => setDialog({ kind: 'edit', asset })}>
              <Pencil size={15} aria-hidden />
              {t('edit')}
            </button>
            {(loanable || asset.active_loan) && (
              <button
                className="button primary"
                type="button"
                onClick={() => setDialog({ kind: 'loan', asset })}
              >
                {asset.active_loan ? <Undo2 size={16} aria-hidden /> : <HandCoins size={16} aria-hidden />}
                {t(asset.active_loan ? 'return' : 'loan')}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="svc-grid">
        <div className="svc-stack">
          <section className="svc-panel svc-stack">
            <h3>{asset.type_name}</h3>
            <dl className="asset-data">
              <div>
                <dt>{t('owner')}</dt>
                <dd>{asset.owner_name ?? t(asset.status === 'ASSIGNED' ? 'unavailable' : 'ownerNone')}</dd>
              </div>
              {asset.active_loan && (
                <div>
                  <dt>{t('issuedAt')}</dt>
                  <dd>{time(asset.active_loan.created_at)}</dd>
                </div>
              )}
              {fields.map((field) => (
                <div key={field.id}>
                  <dt>{field.name}</dt>
                  <dd>
                    <AttributeValue
                      field={field}
                      schemaId={schema.id}
                      open={open}
                      value={
                        Object.hasOwn(asset.attributes, field.key) ? asset.attributes[field.key] : undefined
                      }
                    />
                  </dd>
                </div>
              ))}
              <div>
                <dt>{t('itemId')}</dt>
                <dd>
                  <code>{asset.id}</code>
                </dd>
              </div>
            </dl>
          </section>
          <section className="svc-panel svc-stack" aria-label={t('issues')}>
            <h3>{t('issues')}</h3>
            <DetailSlice
              path={'/assets/' + asset.id + '/issues'}
              initial={asset.issues}
              render={(row) => (
                <Link className="svc-link" key={row.id} to={path('/i/' + row.key)}>
                  {row.key} · {row.summary}
                </Link>
              )}
            />
          </section>
          <AssetGraph schema={schema} asset={asset} open={open} />
        </div>
        <section className="svc-panel svc-stack" aria-label={t('history')}>
          <h3>{t('history')}</h3>
          <DetailSlice
            path={'/assets/' + asset.id + '/history'}
            initial={asset.history}
            render={(row) => <Revision key={row.id} row={row} asset={asset} schema={schema} />}
          />
        </section>
      </div>
      {mayWrite && dialog?.kind === 'edit' && (
        <AssetEditor schema={schema} asset={dialog.asset} close={close} select={() => {}} />
      )}
      {mayWrite && dialog?.kind === 'loan' && <AssetLoan asset={dialog.asset} close={close} />}
    </>
  )
}
export default function AssetDetail({ schema, assetId, back, open }: Props) {
  const t = useText(assetText)
  const refresh = useInvalidate()
  const route = '/assets/' + encodeURIComponent(assetId)
  const asset = useServiceQuery<Asset>(route, true, 60000)
  return (
    <div className="svc-stack">
      <div className="svc-between">
        <button type="button" className="button" onClick={back}>
          <ArrowLeft size={16} aria-hidden />
          {t('browse')}
        </button>
        <button
          type="button"
          className="button"
          disabled={asset.isFetching}
          onClick={() => void refresh(route)}
        >
          <RefreshCw size={15} aria-hidden />
          {t('refresh')}
        </button>
      </div>
      {asset.isError ? (
        <Problem reason={asset.error} retry={() => void asset.refetch()} />
      ) : asset.isPending ? (
        <Loading />
      ) : asset.data.schema_id !== schema.id ? (
        <Problem reason={{ status: 404 }} />
      ) : (
        <Details key={asset.data.id} asset={asset.data} schema={schema} open={open} />
      )}
    </div>
  )
}
