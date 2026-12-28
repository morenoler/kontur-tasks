import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Download, FileCheck2, FileDown } from 'lucide-react'
import type { AssetSchema, AssetAttribute, AssetScalar } from '../../../packages/contracts/src/assets.js'
import type { Accepted, Job } from '../../../packages/contracts/src/jobs.js'
import type { AssetBulk, AssetExport, AssetReceipt } from '../../../packages/contracts/src/asset-imports.js'
import { assetColumns, assetFormats } from '../../../packages/contracts/src/asset-transfer-options.js'
import { useText } from './locale'
import { useSite, useCommand, useInvalidate } from './work-context'
import { Dialog, Cancel, Submit, Problem } from './ui'
import { CheckField, InputField, SelectField, useServiceQuery, useServiceTime } from './service-common'
import { assetScalar } from './asset-model'
import { useAssetStatus, UserField, ObjectField } from './AssetFields'
import { assetText } from './asset-text'
import { transferText } from './asset-transfer-text'

type Props = { schema: AssetSchema; selectedIds: string[]; close: () => void }
type Separator = NonNullable<AssetExport['delimiter']>
export function Delimiter({ value, change }: { value: Separator; change: (v: Separator) => void }) {
  const t = useText(transferText)
  return (
    <SelectField
      label={t('delimiter')}
      value={value}
      onChange={(v) => change(v === ';' ? ';' : v === '\t' ? '\t' : ',')}
    >
      <option value=",">{t('comma')}</option>
      <option value=";">{t('semicolon')}</option>
      <option value={'\t'}>{t('tab')}</option>
    </SelectField>
  )
}

function EditField({
  field,
  schema,
  value,
  edit,
}: {
  field: AssetAttribute
  schema: AssetSchema
  value: string
  edit: (next: string) => void
}) {
  const t = useText(transferText),
    a = useText(assetText)
  const label = field.name
  if (field.kind === 'USER')
    return <UserField schemaId={schema.id} label={label} value={value} change={edit} />
  if (field.kind === 'OBJECT')
    return <ObjectField label={label} selected={value} choose={edit} required={false} />
  if (field.kind === 'BOOLEAN' || field.kind === 'ENUM')
    return (
      <SelectField label={label} value={value} onChange={edit}>
        <option value="">{t('noValue')}</option>
        {field.kind === 'BOOLEAN' ? (
          <>
            <option value="true">{a('yes')}</option>
            <option value="false">{a('no')}</option>
          </>
        ) : (
          field.options.map((option) => <option key={option}>{option}</option>)
        )}
      </SelectField>
    )
  return (
    <InputField
      label={label}
      type={field.kind === 'DATE' ? 'date' : 'text'}
      value={value}
      onChange={edit}
      maxLength={4096}
      hint={t('blank')}
    />
  )
}

export function AssetBulkEditor({
  schema,
  selectedIds,
  close,
  review,
}: Props & { review: (result: AssetReceipt) => void }) {
  const t = useText(transferText),
    status = useAssetStatus()
  const [values, set] = useState<Record<string, string>>({})
  const update = useCommand<AssetReceipt>(review)
  const fields = [
    ...new Map(
      schema.types.flatMap((type) => type.attributes.map((field) => [field.key, field] as const)),
    ).values(),
  ]
  const statuses = [...new Set(schema.types.flatMap((type) => type.statuses))]
  function change(name: string, value: string) {
    set((current) => ({ ...current, [name]: value }))
  }
  function toggle(key: string, label: string) {
    return (
      <CheckField
        checked={Object.hasOwn(values, key)}
        label={t('write') + ' · ' + label}
        onChange={(enabled) =>
          set((current) => {
            const next = { ...current }
            if (enabled) next[key] = ''
            else delete next[key]
            return next
          })
        }
      />
    )
  }
  const changes: AssetBulk['changes'] = {}
  const attrs: Record<string, AssetScalar | null> = {}
  let valid = !!selectedIds.length && !!Object.keys(values).length
  if ('status' in values) {
    if (!values.status) valid = false
    else changes.status = values.status
  }
  if ('owner_id' in values) changes.owner_id = values.owner_id || null
  for (const field of fields) {
    const value = values['attr.' + field.key]
    if (value === undefined) continue
    const converted = assetScalar(field.kind, value, field.options)
    if (converted === undefined) valid = false
    else attrs[field.key] = converted
  }
  if (Object.keys(attrs).length) changes.attributes = attrs
  return (
    <Dialog size="wide" title={t('edit')} onClose={close} busy={update.isPending}>
      <form
        className="dialog-form svc-form svc-stack transfer-panel"
        onSubmit={(event) => {
          event.preventDefault()
          if (valid && !update.isPending)
            update.mutate({
              path: '/assets/bulk',
              options: {
                method: 'POST',
                body: { schema_id: schema.id, asset_ids: selectedIds, changes } satisfies AssetBulk,
              },
            })
        }}
      >
        <strong>
          {t('selection')} · {selectedIds.length}
        </strong>
        <p className="small">{t('reviewEdit')}</p>
        <div className="transfer-card">
          {toggle('status', t('status'))}
          {'status' in values && (
            <SelectField
              label={t('status')}
              required
              value={values.status ?? ''}
              onChange={(v) => change('status', v)}
            >
              <option value="">—</option>
              {statuses.map((v) => (
                <option key={v} value={v}>
                  {status(v)}
                </option>
              ))}
            </SelectField>
          )}
        </div>
        <div className="transfer-card">
          {toggle('owner_id', t('owner_id'))}
          {'owner_id' in values && (
            <UserField
              schemaId={schema.id}
              label={t('owner_id')}
              value={values.owner_id ?? ''}
              change={(v) => change('owner_id', v)}
              hint={t('blank')}
            />
          )}
        </div>
        {fields.map((field) => {
          const key = 'attr.' + field.key
          return (
            <div key={key} className="transfer-card">
              {toggle(key, field.name)}
              {key in values && (
                <EditField
                  schema={schema}
                  field={field}
                  value={values[key] ?? ''}
                  edit={(v) => change(key, v)}
                />
              )}
            </div>
          )
        })}
        {update.isError && <Problem reason={update.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={update.isPending} />
          <Submit busy={update.isPending} disabled={!valid} icon={FileCheck2}>
            {t('preview')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

function DownloadFile({ id }: { id: string }) {
  const t = useText(transferText),
    { path } = useSite(),
    format = useServiceTime()
  const result = useServiceQuery<Job>('/jobs/' + id, true, 2000)
  return (
    <div className="dialog-form svc-form svc-stack transfer-panel">
      {result.isError ? (
        <Problem reason={result.error} />
      ) : result.data?.state === 'SUCCEEDED' && result.data.result_url ? (
        <>
          <strong>
            {t('ready')} · {result.data.format}
          </strong>
          <a className="button primary" href={result.data.result_url} download>
            <Download size={16} aria-hidden />
            {t('download')}
          </a>
          <span className="small muted">{format(result.data.result_expires_at)}</span>
        </>
      ) : result.data?.state === 'FAILED' || result.data?.state === 'CANCELLED' ? (
        <p className="note warning">{t(result.data.state)}</p>
      ) : (
        <p role="status">{t('waiting')}</p>
      )}
      <Link to={path('/jobs')}>{t('jobs')}</Link>
    </div>
  )
}
export function AssetExportDialog({ schema, selectedIds, columns, close }: Props & { columns: string[] }) {
  const t = useText(transferText),
    refresh = useInvalidate()
  const [selected, choose] = useState<string[]>(columns.filter((name) => !name.startsWith('attr.')))
  const [format, pick] = useState<AssetExport['format']>('CSV'),
    [delimiter, separator] = useState<Separator>(',')
  const [job, show] = useState<string>()
  const prepare = useCommand<Accepted>((row) => {
    show(row.job_id)
    void refresh('/jobs')
  })
  const valid = !!selectedIds.length && !!selected.length && selected.length <= 104
  const label = (column: string) => {
    const common = assetColumns.find((key) => key === column)
    return common
      ? t(common)
      : (schema.types.flatMap((row) => row.attributes).find((field) => 'attr.' + field.key === column)
          ?.name ?? column)
  }
  return (
    <Dialog size="wide" title={t('export')} onClose={close} busy={prepare.isPending}>
      {job ? (
        <DownloadFile id={job} />
      ) : (
        <form
          className="dialog-form svc-form svc-stack transfer-panel"
          onSubmit={(event) => {
            event.preventDefault()
            if (valid && !prepare.isPending)
              prepare.mutate({
                path: '/assets/exports',
                options: {
                  method: 'POST',
                  body: {
                    schema_id: schema.id,
                    asset_ids: selectedIds,
                    format,
                    columns: selected,
                    ...(format === 'CSV' ? { delimiter } : {}),
                  } satisfies AssetExport,
                },
              })
          }}
        >
          <strong>
            {t('selection')} · {selectedIds.length}
          </strong>
          <div className="grid-pair">
            <SelectField
              label={t('format')}
              value={format}
              onChange={(v) => pick(assetFormats.find((f) => f === v) ?? format)}
            >
              {assetFormats.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </SelectField>
            {format === 'CSV' && <Delimiter value={delimiter} change={separator} />}
          </div>
          <fieldset className="svc-group">
            <legend>
              {t('columns')} · {selected.length}/104
            </legend>
            {columns.length <= 104 && (
              <CheckField
                label={t('all')}
                checked={selected.length === columns.length}
                onChange={(value) => choose(value ? columns : [])}
              />
            )}
            <div className="svc-checks">
              {columns.map((column) => (
                <CheckField
                  key={column}
                  label={label(column)}
                  checked={selected.includes(column)}
                  disabled={!selected.includes(column) && selected.length >= 104}
                  onChange={(value) =>
                    choose(value ? [...selected, column] : selected.filter((v) => v !== column))
                  }
                />
              ))}
            </div>
            {!selected.length && <p className="field-hint">{t('noColumns')}</p>}
          </fieldset>
          {prepare.isError && <Problem reason={prepare.error} />}
          <footer className="dialog-actions">
            <Cancel onClick={close} disabled={prepare.isPending} />
            <Submit busy={prepare.isPending} disabled={!valid} icon={FileDown}>
              {t('send')}
            </Submit>
          </footer>
        </form>
      )}
    </Dialog>
  )
}
