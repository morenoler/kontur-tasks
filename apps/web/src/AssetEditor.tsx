import { useState } from 'react'
import type {
  Asset,
  AssetSchema,
  AssetInput,
  AssetSummary,
  AssetAttribute,
  AssetType,
} from '../../../packages/contracts/src/assets.js'
import { common, useText } from './locale'
import { assetText } from './asset-text'
import { assetDifference, assetValues } from './asset-model'
import { CheckField, InputField, SelectField } from './service-common'
import { UserField, ObjectField, useAssetStatus } from './AssetFields'
import { Dialog, Cancel, Submit, Problem, requireConfirmation } from './ui'
import { useCommand, useInvalidate } from './work-context'

type AttrProps = {
  schemaId: string
  assetId?: string
  field: AssetAttribute
  value: string
  change: (value: string) => void
}
function ValueField({ schemaId, assetId, field, value, change }: AttrProps) {
  const t = useText(assetText)
  const { name, required, kind } = field
  const hint = [
    required && t('required'),
    field.is_unique && t('unique'),
    field.restricted && t('restricted'),
  ]
    .filter(Boolean)
    .join(' · ')
  switch (kind) {
    case 'NUMBER':
      return (
        <label className="field">
          {name}
          <input
            aria-label={name}
            type="number"
            step="any"
            className="control"
            required={required}
            value={value}
            onChange={(event) => change(event.target.value)}
          />
          {hint && <span className="field-hint">{hint}</span>}
        </label>
      )
    case 'BOOLEAN':
    case 'ENUM':
      return (
        <SelectField label={name} value={value} required={required} onChange={change} hint={hint}>
          <option value="">{required ? t('choice') : '—'}</option>
          {kind === 'BOOLEAN' ? (
            <>
              <option value="true">{t('yes')}</option>
              <option value="false">{t('no')}</option>
            </>
          ) : (
            field.options.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))
          )}
        </SelectField>
      )
    case 'USER':
      return (
        <UserField
          schemaId={schemaId}
          label={name}
          value={value}
          required={required}
          change={change}
          hint={hint}
        />
      )
    case 'OBJECT':
      return (
        <ObjectField label={name} selected={value} required={required} choose={change} exclude={assetId} />
      )
    default:
      return (
        <InputField
          label={name}
          type={kind === 'DATE' ? 'date' : 'text'}
          required={required}
          maxLength={4096}
          value={value}
          onChange={change}
          hint={hint}
        />
      )
  }
}
const initial = (type: AssetType, asset?: AssetSummary) =>
  asset?.type_id === type.id ? asset.status : (type.statuses.find((code) => code !== 'ASSIGNED') ?? '')
const inForm = (asset?: AssetSummary) =>
  Object.fromEntries(Object.entries(asset?.attributes ?? {}).map(([key, value]) => [key, String(value)]))
type Props = { schema: AssetSchema; asset?: AssetSummary; close: () => void; select: (id: string) => void }
export default function AssetEditor({ schema, asset, close, select }: Props) {
  const t = useText(assetText),
    base = useText(common),
    statusName = useAssetStatus()
  const refresh = useInvalidate()
  const [typeId, setType] = useState(asset?.type_id ?? schema.types[0]!.id)
  const [key, setKey] = useState(asset?.asset_key ?? '')
  const [owner, setOwner] = useState(asset?.owner_id ?? '')
  const type = schema.types.find((row) => row.id === typeId)
  const [status, setStatus] = useState(() => (type ? initial(type, asset) : ''))
  const [values, setValues] = useState(() => inForm(asset))
  const [retire, setRetire] = useState(false)
  const [replace, setReplace] = useState(false)
  const locked = asset?.status === 'ASSIGNED' || asset?.status === 'RETIRED'
  const typeChanged = !!asset && asset.type_id !== typeId
  const retiring = status === 'RETIRED' && asset?.status !== 'RETIRED'
  const attributes = assetValues(type?.attributes ?? [], values)
  const input: AssetInput = {
    type_id: typeId,
    asset_key: key.trim(),
    status,
    owner_id: owner || null,
    attributes: attributes ?? {},
  }
  const body = asset ? assetDifference(asset, input, type?.attributes.map((field) => field.key) ?? []) : input
  const ready = !!(
    schema.can_write &&
    type &&
    input.asset_key &&
    attributes &&
    status &&
    (!typeChanged || replace) &&
    (!retiring || retire) &&
    Object.keys(body).length
  )
  const save = useCommand<Asset>(async (row) => {
    await refresh('/assets', '/issues')
    close()
    select(row.id)
  })
  function choose(id: string) {
    const next = schema.types.find((item) => item.id === id)
    if (!next || locked) return
    setType(id)
    setStatus(initial(next, asset))
    setValues(inForm(id === asset?.type_id ? asset : undefined))
    setRetire(false)
    setReplace(false)
  }
  return (
    <Dialog size="wide" title={t(asset ? 'edit' : 'add')} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form svc-form"
        onKeyDown={retiring || typeChanged ? requireConfirmation : undefined}
        onSubmit={(event) => {
          event.preventDefault()
          if (ready && !save.isPending)
            save.mutate({
              path: '/assets' + (asset ? '/' + asset.id : ''),
              options: { method: asset ? 'PATCH' : 'POST', version: asset?.version, body },
            })
        }}
      >
        <div className="svc-grid">
          <SelectField label={t('type')} value={typeId} onChange={choose} required disabled={locked}>
            {schema.types.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </SelectField>
          <InputField label={t('key')} value={key} onChange={setKey} focus required maxLength={128} />
          <SelectField
            label={t('state')}
            value={status}
            onChange={(v) => {
              setStatus(v)
              setRetire(false)
            }}
            required
            disabled={locked}
          >
            {type?.statuses
              .filter((code) => locked || code !== 'ASSIGNED')
              .map((code) => (
                <option key={code} value={code}>
                  {statusName(code)}
                </option>
              ))}
          </SelectField>
          <UserField
            schemaId={schema.id}
            label={t('owner')}
            value={owner}
            change={setOwner}
            disabled={locked}
            original={owner === asset?.owner_id ? asset.owner_name : null}
          />
        </div>
        {locked && <p className="field-hint">{t('editLocked')}</p>}
        {typeChanged && (
          <div className="svc-stack">
            <p className="asset-warning">{t('typeWarning')}</p>
            <CheckField checked={replace} onChange={setReplace} label={t('changeType')} />
          </div>
        )}
        {type && type.attributes.length > 0 && (
          <fieldset className="svc-group">
            <legend>{t('attributes')}</legend>
            <div className="svc-grid">
              {type.attributes.map((field) => (
                <ValueField
                  key={field.id}
                  field={field}
                  schemaId={schema.id}
                  assetId={asset?.id}
                  value={Object.hasOwn(values, field.key) ? values[field.key]! : ''}
                  change={(value) => setValues({ ...values, [field.key]: value })}
                />
              ))}
            </div>
          </fieldset>
        )}
        {retiring && (
          <div className="svc-stack">
            <p className="asset-warning">{t('retireWarning')}</p>
            <CheckField checked={retire} onChange={setRetire} label={t('confirmRetire')} />
          </div>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!ready} danger={retiring}>
            {base('save')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
