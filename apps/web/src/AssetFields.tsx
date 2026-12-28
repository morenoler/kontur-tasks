import { useState } from 'react'
import type { AssetSummary } from '../../../packages/contracts/src/assets.js'
import { assetStates } from '../../../packages/contracts/src/asset-options.js'
import { assetText } from './asset-text'
import { useText } from './locale'
import { InputField, SelectField } from './service-common'
import { useDebounced, usePages } from './work-context'
import { More, Problem } from './ui'
import { Loading } from './frame'

export function useAssetStatus() {
  const t = useText(assetText)
  return (status: string) => {
    const code = assetStates.find((item) => item === status)
    return code ? t(code) : status
  }
}
export function AssetStatus({ status }: { status: string }) {
  const label = useAssetStatus()
  const kind = status === 'AVAILABLE' ? ' positive' : status === 'REPAIR' ? ' warning' : ''
  return <span className={'badge' + kind}>{label(status)}</span>
}

type Person = { id: string; name: string }
export function UserField({
  schemaId,
  label,
  value,
  change,
  disabled,
  required,
  hint,
  original,
}: {
  schemaId: string
  label: string
  value: string
  change: (v: string) => void
  disabled?: boolean
  required?: boolean
  hint?: string
  original?: string | null
}) {
  const t = useText(assetText)
  const users = usePages<Person>('/asset-schemas/' + schemaId + '/users?limit=100', !disabled)
  return (
    <div className="svc-stack">
      <SelectField
        label={label}
        value={value}
        onChange={change}
        disabled={disabled || users.isError}
        required={required}
        hint={hint}
      >
        <option value="">{required ? t('choice') : '—'}</option>
        {value && (disabled || !users.items.some((person) => person.id === value)) && (
          <option value={value}>{original || t('otherUser')}</option>
        )}
        {!disabled &&
          users.isSuccess &&
          users.items.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
      </SelectField>
      {!disabled &&
        (users.isError ? (
          <Problem reason={users.error} retry={() => void users.refetch()} />
        ) : (
          <More list={users} />
        ))}
    </div>
  )
}
type SearchProps = { selected: string; choose: (id: string) => void; exclude: string[]; label?: string }
export function AssetChoice({ selected, choose, exclude, label }: SearchProps) {
  const t = useText(assetText)
  const [query, search] = useState('')
  const q = useDebounced(query.trim())
  const rows = usePages<AssetSummary>('/assets?limit=30' + (q ? '&q=' + encodeURIComponent(q) : ''))
  const visible = rows.items.filter((row) => !exclude.includes(row.id))
  return (
    <div className="svc-stack">
      <InputField
        label={label ?? t('search')}
        value={query}
        onChange={(value) => {
          search(value)
          choose('')
        }}
        maxLength={160}
        type="search"
      />
      {rows.isError ? (
        <Problem reason={rows.error} retry={() => void rows.refetch()} />
      ) : rows.isPending || q !== query.trim() ? (
        <Loading />
      ) : (
        <>
          {visible.length ? (
            <fieldset className="svc-group">
              <legend>{t('assets')}</legend>
              <div className="asset-choices">
                {visible.map((row) => (
                  <label key={row.id} className="svc-check">
                    <input
                      type="radio"
                      name="asset"
                      value={row.id}
                      checked={selected === row.id}
                      onChange={() => choose(row.id)}
                    />
                    <span>
                      {row.asset_key} · {row.type_name}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
            <p className="field-hint">{t('empty')}</p>
          )}
          <More list={rows} />
        </>
      )}
    </div>
  )
}

export function ObjectField({
  label,
  exclude,
  selected,
  choose,
  required,
}: {
  label: string
  exclude?: string
  selected: string
  choose: (id: string) => void
  required: boolean
}) {
  const t = useText(assetText)
  const [query, search] = useState('')
  const q = useDebounced(query.trim())
  const rows = usePages<AssetSummary>('/assets?limit=100' + (q ? '&q=' + encodeURIComponent(q) : ''))
  return (
    <div className="svc-stack">
      <InputField
        label={t('search') + ' · ' + label}
        type="search"
        value={query}
        onChange={search}
        maxLength={160}
      />
      <SelectField
        label={label}
        value={selected}
        required={required}
        onChange={choose}
        disabled={!rows.isSuccess || q !== query.trim()}
      >
        <option value="">{required ? t('choice') : '—'}</option>
        {selected && !rows.items.some((row) => row.id === selected) && (
          <option value={selected}>{t('otherObject')}</option>
        )}
        {rows.isSuccess &&
          rows.items
            .filter((row) => row.id !== exclude)
            .map((row) => (
              <option key={row.id} value={row.id}>
                {row.asset_key} · {row.type_name}
              </option>
            ))}
      </SelectField>
      {rows.isError ? (
        <Problem reason={rows.error} retry={() => void rows.refetch()} />
      ) : (
        <More list={rows} />
      )}
    </div>
  )
}
