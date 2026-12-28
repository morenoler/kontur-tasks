import { Boxes, Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { AssetSchema, AssetSchemaList, AssetSummary } from '../../../packages/contracts/src/assets.js'
import { useText } from './locale'
import { assetText } from './asset-text'
import { useSite, usePages } from './work-context'
import { useProject } from './project-context'
import { useServiceQuery, SelectField } from './service-common'
import { Blank, More, Problem } from './ui'
import { Loading } from './frame'
import AssetRegistry from './AssetRegistry'
import AssetTransfers from './AssetTransfers'
import AssetDetail from './AssetDetail'
import AssetEditor from './AssetEditor'
import AssetSchemaEditor from './AssetSchemaEditor'
import './styles/service.css'
import './styles/assets.css'

type DialogState = { kind: 'schema'; schema?: AssetSchema } | { kind: 'asset'; schema: AssetSchema }
function RelatedAsset({ asset, close }: { asset: AssetSummary; close: () => void }) {
  const { path } = useSite()
  const t = useText(assetText)
  const project = useProject(asset.project_id)
  if (project.isError)
    return (
      <>
        <button type="button" className="button" onClick={close}>
          {t('browse')}
        </button>
        <Problem reason={project.error} />
      </>
    )
  if (project.isPending) return <Loading />
  return (
    <Navigate
      to={path('/p/' + project.data.key + '/assets?schema=' + asset.schema_id + '&asset=' + asset.id)}
    />
  )
}
export default function Assets({ project }: { project: ProjectDetail }) {
  const t = useText(assetText)
  const [params, setParams] = useSearchParams()
  const [external, jump] = useState<AssetSummary>()
  const [dialog, setDialog] = useState<DialogState>()
  const close = () => setDialog(undefined)
  const rows = usePages<AssetSchema>('/asset-schemas?limit=100&project_id=' + project.id)
  const canManage = rows.isSuccess && (rows.data.pages[0] as AssetSchemaList).can_manage
  const requested = params.get('schema')
  const assetId = params.get('asset')
  const current = requested ? rows.items.find((item) => item.id === requested) : rows.items[0]
  const direct = useServiceQuery<AssetSchema>(
    '/asset-schemas/' + encodeURIComponent(requested ?? ''),
    !!requested && rows.isSuccess && !current,
  )
  const schema =
    current ?? (direct.isSuccess && direct.data.project_id === project.id ? direct.data : undefined)
  const options = schema && !current ? [schema, ...rows.items] : rows.items
  const choose = (id: string) => setParams({ schema: id })
  function open(row: AssetSummary) {
    if (row.project_id !== project.id) jump(row)
    else setParams({ schema: row.schema_id, asset: row.id })
  }
  if (rows.isError) return <Problem reason={rows.error} retry={() => void rows.refetch()} />
  if (rows.isPending) return <Loading />
  if (external) return <RelatedAsset asset={external} close={() => jump(undefined)} />
  return (
    <section className="svc-base svc-stack asset-base" aria-label={t('nav')}>
      <div className="svc-between asset-header">
        {options.length ? (
          <SelectField label={t('schema')} value={schema?.id ?? ''} onChange={choose}>
            {!schema && (
              <option value="" disabled>
                {t('choice')}
              </option>
            )}
            {options.map((row) => (
              <option key={row.id} value={row.id}>
                {row.key} · {row.name}
              </option>
            ))}
          </SelectField>
        ) : (
          <h2>{t('nav')}</h2>
        )}
        <div className="svc-actions">
          {schema?.can_manage && (
            <button type="button" className="button" onClick={() => setDialog({ kind: 'schema', schema })}>
              <Pencil size={15} aria-hidden />
              {t('editSchema')}
            </button>
          )}
          {canManage && (
            <button type="button" className="button" onClick={() => setDialog({ kind: 'schema' })}>
              <Plus size={16} aria-hidden />
              {t('addSchema')}
            </button>
          )}
          {schema?.can_write && (
            <button
              type="button"
              className="button primary"
              onClick={() => setDialog({ kind: 'asset', schema })}
            >
              <Plus size={16} aria-hidden />
              {t('add')}
            </button>
          )}
        </div>
      </div>
      <More list={rows} />
      {!schema ? (
        requested ? (
          direct.isPending ? (
            <Loading />
          ) : (
            <Problem reason={direct.error ?? { status: 404 }} />
          )
        ) : (
          <Blank title={t('emptySchemas')} icon={Boxes} hint={t('emptyHint')} />
        )
      ) : assetId ? (
        <AssetDetail
          key={assetId}
          schema={schema}
          assetId={assetId}
          open={open}
          back={() => choose(schema.id)}
        />
      ) : (
        <AssetRegistry
          key={schema.id}
          schema={schema}
          open={open}
          transfers={(selectedIds, reload) => (
            <AssetTransfers schema={schema} selectedIds={selectedIds} reload={reload} />
          )}
        />
      )}
      {canManage && dialog?.kind === 'schema' && (
        <AssetSchemaEditor schema={dialog.schema} projectId={project.id} select={choose} close={close} />
      )}
      {schema?.can_write && dialog?.kind === 'asset' && (
        <AssetEditor
          schema={dialog.schema}
          close={close}
          select={(id) => setParams({ schema: dialog.schema.id, asset: id })}
        />
      )}
    </section>
  )
}
