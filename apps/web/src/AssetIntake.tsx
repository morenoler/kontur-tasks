import { useMemo, useState } from 'react'
import { FileCheck2, KeyRound, Plus } from 'lucide-react'
import type { AssetSchema, AssetType } from '../../../packages/contracts/src/assets.js'
import type {
  AssetImport,
  AssetMapping,
  AssetReceipt,
  AssetSource,
} from '../../../packages/contracts/src/asset-imports.js'
import {
  assetUnits,
  inventoryTable,
  maxSnapshotLength,
  type InventoryFile,
} from '../../../packages/contracts/src/asset-transfer-options.js'
import { useText } from './locale'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import { Dialog, Cancel, More, Submit, Problem } from './ui'
import { SelectField, InputField } from './service-common'
import { IssuedSecret, type Issued } from './IntegrationShared'
import { CreateToken } from './Tokens'
import { transferText } from './asset-transfer-text'
import { Delimiter } from './AssetSelection'

type Props = {
  schema: AssetSchema
  token: boolean
  original?: AssetImport
  close: () => void
  review: (result: AssetReceipt, original: AssetImport) => void
}
type Mapping = Record<string, string>
const base = ['external_id', 'asset_key', 'status', 'owner_id'] as const
const attribute = (key: string) => 'attr.' + key

function assigned(type: AssetType, headers: string[], choices: Mapping) {
  const mapping: AssetMapping = { external_id: '', attributes: {} }
  const keys: string[] = []
  const match = (name: string, ...labels: string[]) => {
    if (Object.hasOwn(choices, name)) return choices[name]!
    return (
      headers.find((h) => labels.includes(h)) ??
      headers.find((h) => labels.some((label) => label.toLowerCase() === h.toLowerCase())) ??
      ''
    )
  }
  for (const key of base) {
    const column = match(key, key, ...(key === 'external_id' ? ['external id', 'id', 'Внешний ключ'] : []))
    if (column) {
      mapping[key] = column
      keys.push(column)
    }
  }
  for (const field of type.attributes) {
    const name = attribute(field.key),
      column = match(name, name, field.key, field.name)
    if (!column) continue
    keys.push(column)
    const from = assetUnits.find((unit) => unit === choices['from.' + name])
    const to =
      assetUnits.find((unit) => unit === choices['to.' + name]) ??
      assetUnits.find((unit) => unit.toLowerCase() === field.key.split('_').at(-1)?.toLowerCase()) ??
      from
    mapping.attributes[field.key] = { column, ...(from && to ? { unit: { from, to } } : {}) }
  }
  const duplicate = new Set(keys).size !== keys.length
  return { mapping, duplicate }
}
function previous(input?: AssetImport) {
  const values: Mapping = {}
  if (!input) return values
  for (const key of base) values[key] = input.mapping[key] ?? ''
  for (const [key, rule] of Object.entries(input.mapping.attributes)) {
    values[attribute(key)] = rule.column
    if (rule.unit) {
      values['from.' + attribute(key)] = rule.unit.from
      values['to.' + attribute(key)] = rule.unit.to
    }
  }
  return values
}

function SourcePicker({
  schema,
  selected,
  change,
  issue,
  type,
}: {
  schema: AssetSchema
  selected: string
  change: (id: string) => void
  issue?: (row: AssetSource) => void
  type: string
}) {
  const t = useText(transferText),
    refresh = useInvalidate(),
    { tenant } = useSite()
  const [name, rename] = useState(''),
    [confirm, ask] = useState(false)
  const list = usePages<AssetSource>('/assets/sources?schema_id=' + schema.id + '&limit=100')
  const source = list.items.find((row) => row.id === selected)
  const command = useCommand<AssetSource>(async (row) => {
    await refresh('/assets/sources', '/tokens', '/assets/transfers')
    rename('')
    ask(false)
    change(row.active ? row.id : '')
  })
  function toggle() {
    if (!source || command.isPending) return
    if (source.active && !confirm) {
      ask(true)
      return
    }
    command.mutate({
      path: '/assets/sources/' + source.id,
      options: { method: 'PATCH', version: source.version, body: { active: !source.active } },
    })
  }
  return (
    <section className="svc-group svc-stack">
      <strong>{t('sources')}</strong>
      <p className="small muted">{t('sourceHelp')}</p>
      <div className="grid-pair">
        <SelectField
          label={t('source')}
          value={selected}
          required
          onChange={(next) => {
            ask(false)
            change(next)
          }}
        >
          <option value="">—</option>
          {list.items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
              {item.active ? '' : ' · ' + t('disabled')}
            </option>
          ))}
        </SelectField>
        <div className="svc-actions transfer-source">
          {source?.active && issue && (
            <button type="button" className="button" onClick={() => issue(source)}>
              <KeyRound size={16} aria-hidden />
              {t('api')}
            </button>
          )}
          {source && !confirm && (
            <button type="button" className="button" disabled={command.isPending} onClick={toggle}>
              {t(source.active ? 'off' : 'on')}
            </button>
          )}
        </div>
      </div>
      {source?.active && issue && (
        <details className="transfer-more">
          <summary>{t('ids')}</summary>
          <p className="small">{t('reviewHelp')}</p>
          <code className="svc-text">
            {'POST /api/v1/tenants/' +
              tenant.id +
              '/assets/snapshots\nschema_id = ' +
              schema.id +
              '\nsource_id = ' +
              source.id +
              '\ntype_id = ' +
              type}
          </code>
        </details>
      )}
      {confirm && (
        <div className="note warning">
          <p>{t('disable')}</p>
          <div className="svc-actions">
            <button type="button" className="button" onClick={() => ask(false)}>
              {t('clear')}
            </button>
            <button type="button" className="button" onClick={toggle} disabled={command.isPending}>
              {t('yes')}
            </button>
          </div>
        </div>
      )}
      {list.isError ? <Problem reason={list.error} /> : <More list={list} />}
      {list.isSuccess && !list.items.length && <p className="small">{t('sourceEmpty')}</p>}
      <form
        className="transfer-create"
        onSubmit={(event) => {
          event.preventDefault()
          if (name.trim() && !command.isPending)
            command.mutate({
              path: '/assets/sources',
              options: { method: 'POST', body: { schema_id: schema.id, name: name.trim() } },
            })
        }}
      >
        <InputField label={t('sourceName')} value={name} onChange={rename} maxLength={120} />
        <Submit busy={command.isPending} disabled={!name.trim()} icon={Plus}>
          {t('create')}
        </Submit>
      </form>
      {command.isError && <Problem reason={command.error} />}
    </section>
  )
}

export default function AssetIntake({ schema, original, token, close, review }: Props) {
  const t = useText(transferText)
  const [provider, select] = useState(original?.source_id ?? '')
  const [typeId, pick] = useState(original?.type_id ?? schema.types[0]!.id)
  const type = schema.types.find((row) => row.id === typeId) ?? schema.types[0]!
  const [file, set] = useState<InventoryFile>(
    original
      ? { content: original.content, format: original.format, delimiter: original.delimiter }
      : { format: 'CSV', content: '', delimiter: ',' },
  )
  const [chosen, map] = useState(() => previous(original))
  const [reading, uploading] = useState(false),
    [bad, failed] = useState(false)
  const [create, key] = useState<AssetSource>(),
    [issued, show] = useState<Issued>()
  const headers = useMemo(() => {
    try {
      return inventoryTable(file).headers
    } catch {
      return []
    }
  }, [file])
  const { mapping, duplicate } = assigned(type, headers, chosen)
  const data: AssetImport = { ...file, schema_id: schema.id, type_id: type.id, source_id: provider, mapping }
  const prepare = useCommand<AssetReceipt>((result) => review(result, data))
  const valid =
    !!provider &&
    !!mapping.external_id &&
    !duplicate &&
    !!headers.length &&
    !bad &&
    !reading &&
    !prepare.isPending
  function setFile(next: InventoryFile) {
    failed(false)
    set(next)
    map({})
    prepare.reset()
  }
  async function fileRead(value: File) {
    uploading(true)
    try {
      if (value.size > 1024 * 1024) throw Error('Size')
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await value.arrayBuffer())
      const format = value.name.toLowerCase().endsWith('.json') ? 'JSON' : 'CSV'
      setFile({ ...file, content, format })
    } catch {
      setFile({ ...file, content: '' })
      failed(true)
    } finally {
      uploading(false)
    }
  }
  function choose(name: string, value: string) {
    map((values) => ({ ...values, [name]: value }))
  }
  function column(name: string, label: string, value: string, required = false) {
    return (
      <SelectField
        key={name}
        label={label}
        value={value}
        onChange={(next) => choose(name, next)}
        required={required}
      >
        <option value="">{required ? '—' : t('skip')}</option>
        {headers.map((header) => (
          <option key={header} value={header}>
            {header}
          </option>
        ))}
      </SelectField>
    )
  }
  if (create)
    return (
      <CreateToken
        source={create}
        close={() => key(undefined)}
        issued={(value) => {
          key(undefined)
          show(value)
        }}
      />
    )
  if (issued) return <IssuedSecret issued={issued} close={() => show(undefined)} />
  return (
    <Dialog size="wide" title={t('import')} onClose={close} busy={prepare.isPending}>
      <div className="dialog-form svc-form svc-stack transfer-panel">
        <SourcePicker
          schema={schema}
          selected={provider}
          change={select}
          issue={token ? key : undefined}
          type={type.id}
        />
        <form
          className="svc-stack"
          onSubmit={(event) => {
            event.preventDefault()
            if (valid) prepare.mutate({ path: '/assets/imports', options: { method: 'POST', body: data } })
          }}
        >
          <SelectField
            label={t('type')}
            value={type.id}
            required
            onChange={(id) => {
              pick(id)
              map({})
            }}
          >
            {schema.types.map((row) => (
              <option value={row.id} key={row.id}>
                {row.name}
              </option>
            ))}
          </SelectField>
          <div className="grid-pair">
            <SelectField
              label={t('format')}
              value={file.format}
              disabled={reading}
              onChange={(v) => setFile({ ...file, format: v === 'JSON' ? 'JSON' : 'CSV' })}
            >
              <option>CSV</option>
              <option>JSON</option>
            </SelectField>
            {file.format === 'CSV' && (
              <Delimiter
                value={file.delimiter ?? ','}
                change={(delimiter) => setFile({ ...file, delimiter })}
              />
            )}
          </div>
          <label className="field">
            {t('file')}
            <input
              type="file"
              className="control"
              disabled={reading}
              accept=".csv,.json,.tsv,application/json,text/csv"
              onChange={(event) => {
                const value = event.currentTarget.files?.[0]
                if (value) void fileRead(value)
              }}
            />
          </label>
          <label className="field">
            {t('contents')}
            <textarea
              aria-label={t('contents')}
              className="control transfer-file"
              rows={4}
              maxLength={maxSnapshotLength}
              required
              disabled={reading}
              value={file.content}
              onChange={(event) => setFile({ ...file, content: event.target.value })}
              placeholder={
                file.format === 'CSV'
                  ? 'external_id,serial_number,ram_gb\nPC-01,AB-12,16'
                  : '[{"external_id":"PC-01","serial_number":"AB-12"}]'
              }
            />
          </label>
          <p className="field-hint">{t('help')}</p>
          {(bad || (!headers.length && !!file.content)) && (
            <p className="note warning" role="alert">
              {t('readError')}
            </p>
          )}
          {!!headers.length && (
            <fieldset className="svc-group">
              <legend>{t('mapping')}</legend>
              <p className="small muted">{t('mappingHint')}</p>
              <div className="grid-pair">
                {base.map((field) =>
                  column(
                    field,
                    t(field === 'external_id' ? 'external' : field),
                    mapping[field] ?? '',
                    field === 'external_id',
                  ),
                )}
              </div>
              {type.attributes.map((field) => {
                const name = attribute(field.key),
                  rule = mapping.attributes[field.key]
                return (
                  <div key={field.key} className="transfer-map">
                    {column(name, field.name, rule?.column ?? '')}
                    {field.kind === 'NUMBER' && rule && (
                      <>
                        <SelectField
                          label={t('unit') + ' · ' + field.name}
                          value={rule.unit?.from ?? ''}
                          onChange={(v) => choose('from.' + name, v)}
                        >
                          <option value="">{t('auto')}</option>
                          {assetUnits.map((unit) => (
                            <option key={unit}>{unit}</option>
                          ))}
                        </SelectField>
                        {rule.unit && (
                          <SelectField
                            label={t('target') + ' · ' + field.name}
                            value={rule.unit.to}
                            onChange={(v) => choose('to.' + name, v)}
                          >
                            {assetUnits.map((unit) => (
                              <option key={unit}>{unit}</option>
                            ))}
                          </SelectField>
                        )}
                      </>
                    )}
                  </div>
                )
              })}
              {duplicate && (
                <p role="alert" className="field-error">
                  {t('duplicate')}
                </p>
              )}
            </fieldset>
          )}
          {prepare.isError && <Problem reason={prepare.error} />}
          <footer className="dialog-actions">
            <Cancel onClick={close} disabled={prepare.isPending} />
            <Submit busy={prepare.isPending} disabled={!valid} icon={FileCheck2}>
              {t('preview')}
            </Submit>
          </footer>
        </form>
      </div>
    </Dialog>
  )
}
