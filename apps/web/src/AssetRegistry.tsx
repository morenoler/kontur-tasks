import { Search, SlidersHorizontal } from 'lucide-react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import type { AssetSummary, AssetSchema } from '../../../packages/contracts/src/assets.js'
import type { AssetTransferOptions } from '../../../packages/contracts/src/asset-imports.js'
import { assetText } from './asset-text'
import { assetQueryExample } from './asset-model'
import { useText } from './locale'
import { useSite, useInvalidate } from './work-context'
import { InputField, SelectField, CheckField, toggled, useServiceQuery } from './service-common'
import { AssetStatus } from './AssetFields'
import { More, Blank, Problem } from './ui'
import { Loading } from './frame'

type AssetPage = { data: AssetSummary[]; next_cursor: string | null; has_more: boolean }
type Criteria = { type: string; query: string; aql: string }
type Props = {
  schema: AssetSchema
  open: (asset: AssetSummary) => void
  transfers?: (selectedIds: string[], reload: () => void) => ReactNode
}
const empty = { type: '', query: '', aql: '' }

function Results({ schema, open, transfers, criteria }: { criteria: Criteria } & Props) {
  const t = useText(assetText)
  const { key, api } = useSite()
  const refresh = useInvalidate()
  const [chosen, setChosen] = useState<string[]>([])
  const { query, type, aql } = criteria
  const params = new URLSearchParams({ schema_id: schema.id, limit: '50' })
  if (type) params.set('type_id', type)
  if (query) params.set('q', query)
  const route = aql ? '/assets/search' : '/assets?' + params
  const list = useInfiniteQuery({
    queryKey: [...key, route, schema.id, aql],
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam: cursor }) =>
      aql
        ? api.request<AssetPage>(route, {
            method: 'POST',
            body: { schema_id: schema.id, aql, limit: 50, ...(cursor && { cursor }) },
            signal,
            idempotencyKey: crypto.randomUUID(),
          })
        : api.request<AssetPage>(route + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { signal }),
    getNextPageParam: (last) => (last.has_more ? last.next_cursor : null),
    gcTime: 0,
  })
  const rows = list.isSuccess ? list.data.pages.flatMap((page) => page.data) : []
  const visible = new Set(rows.map((row) => row.id))
  const selected = chosen.filter((id) => visible.has(id))
  const options = useServiceQuery<AssetTransferOptions>(
    '/assets/transfer-options?schema_id=' + schema.id,
    !!transfers,
  )
  const pick = !!transfers && options.isSuccess && (options.data.can_import || options.data.can_export)
  function reload() {
    setChosen([])
    void refresh('/assets', '/asset-schemas', '/issues')
  }
  return (
    <section className="svc-stack" aria-label={t(aql ? 'searchResults' : 'assets')}>
      {transfers?.(selected, reload)}
      {pick && !!rows.length && (
        <div className="svc-between">
          <CheckField
            label={t('selectAll')}
            checked={selected.length === Math.min(1000, rows.length)}
            onChange={(v) => setChosen(v ? rows.map((row) => row.id).slice(0, 1000) : [])}
          />
          <span className="field-hint" aria-live="polite">
            {t('selected')} · {selected.length}/1000
          </span>
        </div>
      )}
      {list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : !rows.length ? (
        <Blank icon={SlidersHorizontal} title={t('empty')} />
      ) : (
        <>
          <div className="asset-list">
            <div className="asset-list-head">
              <span>{t('key')}</span>
              <span>{t('type')}</span>
              <span>{t('owner')}</span>
              <span>{t('state')}</span>
            </div>
            {rows.map((row) => (
              <div key={row.id} className="asset-line">
                <div className="svc-line">
                  {pick && (
                    <input
                      type="checkbox"
                      aria-label={t('select') + ' · ' + row.asset_key}
                      checked={selected.includes(row.id)}
                      disabled={!selected.includes(row.id) && selected.length >= 1000}
                      onChange={() => setChosen(toggled(selected, row.id))}
                    />
                  )}
                  <button className="svc-link" type="button" onClick={() => open(row)}>
                    {row.asset_key}
                  </button>
                </div>
                <span>{row.type_name}</span>
                <span>{row.owner_name ?? t('ownerNone')}</span>
                <div>
                  <AssetStatus status={row.status} />
                </div>
              </div>
            ))}
          </div>
          <More list={list} />
        </>
      )}
    </section>
  )
}

export default function AssetRegistry(props: Props) {
  const t = useText(assetText)
  const { schema } = props
  const [advanced, setAdvanced] = useState(false)
  const [query, search] = useState('')
  const [type, filter] = useState('')
  const [aql, update] = useState('')
  const [criteria, apply] = useState<Criteria>(empty)
  const target = schema.types.find((row) => row.id === type) ?? schema.types[0]!
  const example = assetQueryExample(target)
  function reset() {
    update('')
    filter('')
    search('')
    apply(empty)
  }
  return (
    <div className="svc-stack">
      <form
        className="svc-stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (advanced && !aql.trim()) return
          apply(advanced ? { ...empty, aql: aql.trim() } : { ...empty, query: query.trim(), type })
        }}
      >
        <div className="svc-between">
          <div className="asset-modes">
            <button
              type="button"
              aria-pressed={!advanced}
              onClick={() => {
                setAdvanced(false)
                apply({ ...empty, query: query.trim(), type })
              }}
            >
              {t('list')}
            </button>
            <button type="button" aria-pressed={advanced} onClick={() => setAdvanced(true)}>
              AQL
            </button>
          </div>
          <button type="button" className="button" onClick={reset}>
            {t('reset')}
          </button>
        </div>
        {advanced ? (
          <div className="svc-stack">
            <label className="field">
              {t('query')}
              <textarea
                className="control asset-aql"
                rows={3}
                maxLength={8192}
                value={aql}
                onChange={(e) => update(e.target.value)}
                required
                placeholder={example}
              />
            </label>
            <details className="svc-panel">
              <summary>{t('queryGuide')}</summary>
              <div className="svc-stack">
                <p>{t('hintAql')}</p>
                <p>{t('queryValues')}</p>
                <code className="asset-example">{example}</code>
                <button type="button" className="button" onClick={() => update(example)}>
                  {t('example')}
                </button>
                {schema.types.map((row) => (
                  <div key={row.id}>
                    <strong>
                      {row.key} · {row.name}
                    </strong>
                    <p className="field-hint">{row.statuses.join(' · ')}</p>
                    {row.attributes
                      .filter((field) => schema.can_write || !field.restricted)
                      .map((field) => (
                        <p key={field.id}>
                          <code>attr.{field.key}</code> · {field.name} · {t(field.kind)}
                        </p>
                      ))}
                  </div>
                ))}
              </div>
            </details>
            <button className="button primary" disabled={!aql.trim()}>
              <Search size={16} aria-hidden />
              {t('find')}
            </button>
          </div>
        ) : (
          <div className="svc-line asset-filters">
            <InputField label={t('search')} type="search" value={query} onChange={search} maxLength={160} />
            <SelectField label={t('type')} value={type} onChange={filter}>
              <option value="">{t('all')}</option>
              {schema.types.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </SelectField>
            <button className="button primary">
              <Search size={16} aria-hidden />
              {t('find')}
            </button>
          </div>
        )}
      </form>
      {criteria.aql && <code className="asset-example">{criteria.aql}</code>}
      <Results key={JSON.stringify(criteria)} {...props} criteria={criteria} />
    </div>
  )
}
