import { useState } from 'react'
import { FileDown, FileUp, History, Layers3, RefreshCw } from 'lucide-react'
import type { AssetSchema } from '../../../packages/contracts/src/assets.js'
import type {
  AssetImport,
  AssetReceipt,
  AssetTransferOptions,
} from '../../../packages/contracts/src/asset-imports.js'
import { useText } from './locale'
import { useServiceQuery, useServiceTime } from './service-common'
import { usePages, useInvalidate } from './work-context'
import { Loading } from './frame'
import { Dialog, More, Blank, Problem } from './ui'
import { transferText } from './asset-transfer-text'
import AssetIntake from './AssetIntake'
import AssetTransferPlan from './AssetTransferPlan'
import { AssetBulkEditor, AssetExportDialog } from './AssetSelection'
import './styles/asset-transfers.css'

type Props = { schema: AssetSchema; selectedIds: string[]; reload: () => void }
type DialogView = 'import' | 'edit' | 'export' | 'plans' | AssetReceipt
function Queue({
  schema,
  open,
  close,
}: {
  schema: AssetSchema
  open: (plan: AssetReceipt) => void
  close: () => void
}) {
  const t = useText(transferText),
    when = useServiceTime()
  const items = usePages<AssetReceipt>(
    '/assets/transfers?schema_id=' + schema.id + '&limit=25',
    true,
    (data) => (data.some((row) => row.state === 'EXECUTING') ? 4000 : 15000),
  )
  return (
    <Dialog size="wide" title={t('plans')} onClose={close}>
      <section className="dialog-form svc-form svc-stack transfer-panel">
        <div className="svc-between">
          <strong>{schema.name}</strong>
          <button
            className="button"
            type="button"
            disabled={items.isFetching}
            onClick={() => void items.refetch()}
          >
            <RefreshCw size={16} aria-hidden />
            {t('reload')}
          </button>
        </div>
        {items.isError ? (
          <Problem reason={items.error} />
        ) : items.isPending ? (
          <Loading />
        ) : items.items.length ? (
          <>
            {items.items.map((row) => (
              <article key={row.id} className="transfer-card">
                <div className="svc-between">
                  <button type="button" className="transfer-link" onClick={() => open(row)}>
                    {t(row.submitted ? 'remote' : row.operation === 'EDIT' ? 'edit' : 'manual')} ·{' '}
                    {when(row.created_at)} · {row.id.slice(0, 8)}
                  </button>
                  <span className={'badge ' + (row.state === 'PREVIEW' ? 'amber' : '')}>{t(row.state)}</span>
                </div>
                <div className="svc-line small">
                  <span>
                    {t('rows')} {row.total}
                  </span>
                  <span>
                    {t('CREATE')} {row.create}
                  </span>
                  <span>
                    {t('UPDATE')} {row.update}
                  </span>
                  <span>
                    {t('LINK')} {row.link}
                  </span>
                  <span>
                    {t('CONFLICT')} {row.conflicts}
                  </span>
                </div>
              </article>
            ))}
            <More list={items} />
          </>
        ) : (
          <Blank title={t('empty')} />
        )}
      </section>
    </Dialog>
  )
}

export default function AssetTransfers({ schema, selectedIds, reload }: Props) {
  const t = useText(transferText),
    refresh = useInvalidate()
  const options = useServiceQuery<AssetTransferOptions>('/assets/transfer-options?schema_id=' + schema.id)
  const [dialog, open] = useState<DialogView>()
  const [draft, remember] = useState<AssetImport>()
  function close() {
    open(undefined)
    remember(undefined)
  }
  function review(row: AssetReceipt, original?: AssetImport) {
    remember(original)
    open(row)
    void refresh('/assets/transfers')
  }
  if (options.isError) return <Problem reason={options.error} retry={() => void options.refetch()} />
  if (!options.isSuccess) return null
  const { can_import, can_export, columns, can_token } = options.data
  if (!can_import && !can_export) return null
  return (
    <>
      <div className="svc-actions asset-transfers">
        {can_import && (
          <>
            <button type="button" className="button" onClick={() => open('import')}>
              <FileUp size={16} aria-hidden />
              {t('import')}
            </button>
            <button type="button" className="button" onClick={() => open('plans')}>
              <History size={16} aria-hidden />
              {t('plans')}
            </button>
            <button
              type="button"
              className="button"
              disabled={!selectedIds.length}
              title={!selectedIds.length ? t('choose') : undefined}
              onClick={() => open('edit')}
            >
              <Layers3 size={16} aria-hidden />
              {t('edit')}
            </button>
          </>
        )}
        {can_export && (
          <button
            type="button"
            className="button"
            disabled={!selectedIds.length}
            title={!selectedIds.length ? t('choose') : undefined}
            onClick={() => open('export')}
          >
            <FileDown size={16} aria-hidden />
            {t('export')}
          </button>
        )}
      </div>
      {can_import && dialog === 'import' && (
        <AssetIntake schema={schema} original={draft} token={can_token} review={review} close={close} />
      )}
      {can_import && dialog === 'plans' && (
        <Queue schema={schema} open={(row) => review(row)} close={close} />
      )}
      {can_import && dialog === 'edit' && (
        <AssetBulkEditor schema={schema} selectedIds={selectedIds} close={close} review={review} />
      )}
      {can_export && dialog === 'export' && (
        <AssetExportDialog schema={schema} selectedIds={selectedIds} close={close} columns={columns} />
      )}
      {can_import && typeof dialog === 'object' && (
        <AssetTransferPlan
          schema={schema}
          receipt={dialog}
          close={close}
          reload={reload}
          revise={draft ? () => open('import') : undefined}
        />
      )}
    </>
  )
}
