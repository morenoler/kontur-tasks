import { ArrowDownRight, ArrowUpRight, Minus, Plus, Trash2 } from 'lucide-react'
import { useQueries } from '@tanstack/react-query'
import { useState } from 'react'
import type {
  AssetDirection,
  AssetSchema,
  AssetSummary,
  AssetLinkGroup,
} from '../../../packages/contracts/src/assets.js'
import { assetDirections } from '../../../packages/contracts/src/asset-options.js'
import { assetGraph } from './asset-model'
import { assetText } from './asset-text'
import { common, useText } from './locale'
import { AssetChoice, AssetStatus } from './AssetFields'
import { useSite, useCommand, useInvalidate } from './work-context'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { SelectField } from './service-common'
import { Loading } from './frame'

type List = { data: AssetLinkGroup[]; next_cursor: string | null; has_more: boolean }
type GraphPage = { id: string; cursor: string | null }
type Edge = AssetLinkGroup['edges'][number]
type Editing =
  | { kind: 'remove'; edge: Edge; target: AssetSummary; source: AssetSummary }
  | { kind: 'add'; source: AssetSummary }
function LinkEditor({ schema, editor, close }: { schema: AssetSchema; editor: Editing; close: () => void }) {
  const t = useText(assetText),
    base = useText(common)
  const refresh = useInvalidate()
  const [selected, choose] = useState('')
  const [kind, setKind] = useState(schema.link_kinds[0] ?? '')
  const save = useCommand(async () => {
    await refresh('/assets', '/issues')
    close()
  })
  const remove = editor.kind === 'remove'
  const source = editor.source
  const path = '/assets/' + source.id + '/links'
  const ready = remove || !!(kind && selected)
  return (
    <Dialog
      size={remove ? 'small' : 'regular'}
      title={t(remove ? 'unlink' : 'addLink')}
      onClose={close}
      busy={save.isPending}
    >
      <form
        className="dialog-form svc-form"
        onKeyDown={remove ? requireConfirmation : undefined}
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || save.isPending) return
          if (remove)
            save.mutate({
              path: path + '/' + editor.edge.id,
              options: { method: 'DELETE', version: source.version },
            })
          else
            save.mutate({
              path,
              options: { method: 'POST', version: source.version, body: { target_id: selected, kind } },
            })
        }}
      >
        {remove ? (
          <>
            <strong>
              {source.asset_key} → {editor.edge.kind} → {editor.target.asset_key}
            </strong>
            <p>{t('unlinkHint')}</p>
          </>
        ) : (
          <>
            <strong>{source.asset_key}</strong>
            <SelectField label={t('linkKind')} value={kind} onChange={setKind} required>
              {schema.link_kinds.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </SelectField>
            <AssetChoice selected={selected} choose={choose} exclude={[source.id]} />
          </>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!ready} danger={remove}>
            {remove ? base('delete') : t('connect')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

type GraphProps = { schema: AssetSchema; asset: AssetSummary; open: (asset: AssetSummary) => void }
function GraphRows({
  asset,
  direction,
  open,
  edit,
}: Pick<GraphProps, 'asset' | 'open'> & { direction: AssetDirection; edit: (v: Editing) => void }) {
  const t = useText(assetText),
    base = useText(common)
  const { key, api } = useSite()
  const [pages, setPages] = useState<GraphPage[]>([{ id: asset.id, cursor: null }])
  const queries = useQueries({
    queries: pages.map(({ id, cursor }) => {
      const route =
        '/assets/' +
        id +
        '/links?direction=' +
        direction +
        '&limit=30' +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
      return {
        queryKey: [...key, route],
        queryFn: ({ signal }: { signal: AbortSignal }) => api.request<List>(route, { signal }),
        gcTime: 0,
      }
    }),
  })
  const groups = new Map<string, AssetLinkGroup[]>()
  const last = new Map<string, number>()
  pages.forEach(({ id, cursor }, index) => {
    const prior = last.get(id)
    if (
      cursor &&
      (prior === undefined || queries[prior]?.data?.next_cursor !== cursor || queries[prior]?.isError)
    )
      return
    const page = queries[index]!
    if (page.isSuccess) groups.set(id, [...(groups.get(id) ?? []), ...page.data.data])
    last.set(id, index)
  })
  const vertices = assetGraph(asset, groups)
  function expand(id: string) {
    if (last.has(id)) {
      const remaining = new Map(groups)
      remaining.delete(id)
      const visible = new Set(assetGraph(asset, remaining).map((row) => row.asset.id))
      setPages(pages.filter((row) => row.id !== id && visible.has(row.id)))
    } else setPages([...pages, { id, cursor: null }])
  }
  return (
    <ol className="asset-graph">
      {vertices.map(({ asset: item, depth, links }) => {
        const index = last.get(item.id)
        const request = index === undefined ? undefined : queries[index]
        const cursor = request?.data?.next_cursor
        return (
          <li key={item.id} className="asset-node" style={{ marginInlineStart: Math.min(depth, 4) * 10 }}>
            <div className="svc-between">
              <div className="svc-line">
                {depth === 0 ? (
                  <strong>{item.asset_key}</strong>
                ) : (
                  <button className="svc-link" type="button" onClick={() => open(item)}>
                    {item.asset_key}
                  </button>
                )}
                <AssetStatus status={item.status} />
              </div>
              {depth > 0 && (
                <button
                  type="button"
                  className="button"
                  aria-expanded={!!request}
                  aria-label={t(request ? 'collapse' : 'expand') + ' · ' + item.asset_key}
                  onClick={() => expand(item.id)}
                >
                  {request ? <Minus size={14} aria-hidden /> : <Plus size={14} aria-hidden />}
                  {t(request ? 'collapse' : 'expand')}
                </button>
              )}
            </div>
            <p className="field-hint">
              {item.type_name} · {t('depth')} {depth}
            </p>
            {links.map(({ from, ...edge }) => {
              const outward = edge.direction === 'OUT'
              const source = outward ? from : item,
                target = outward ? item : from
              return (
                <div key={edge.id} className="svc-line asset-edge">
                  {outward ? (
                    <ArrowDownRight size={15} aria-hidden />
                  ) : (
                    <ArrowUpRight size={15} aria-hidden />
                  )}
                  <span>
                    {from.asset_key} · {t(edge.direction)} · {edge.kind}
                  </span>
                  {edge.managed ? (
                    <span className="field-hint">{t('managed')}</span>
                  ) : (
                    source.can_write && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={t('unlink') + ' · ' + target.asset_key + ' · ' + edge.kind}
                        onClick={() => edit({ kind: 'remove', edge, source, target })}
                      >
                        <Trash2 size={15} aria-hidden />
                      </button>
                    )
                  )}
                </div>
              )
            })}
            {request?.isPending && <Loading />}
            {request?.isError && <Problem reason={request.error} retry={() => void request.refetch()} />}
            {request?.isSuccess && request.data.has_more && cursor && (
              <button
                type="button"
                className="button"
                onClick={() => setPages([...pages, { id: item.id, cursor }])}
              >
                {base('more')}
              </button>
            )}
            {request?.isSuccess && !groups.get(item.id)?.length && <p className="field-hint">{t('none')}</p>}
          </li>
        )
      })}
    </ol>
  )
}

export default function AssetGraph({ asset, schema, open }: GraphProps) {
  const t = useText(assetText)
  const [direction, choose] = useState<AssetDirection>('BOTH')
  const [editor, setEditor] = useState<Editing>()
  return (
    <section className="svc-panel svc-stack" aria-label={t('related')}>
      <div className="svc-between">
        <h3>{t('related')}</h3>
        {asset.can_write && !!schema.link_kinds.length && (
          <button className="button" type="button" onClick={() => setEditor({ kind: 'add', source: asset })}>
            <Plus size={15} aria-hidden />
            {t('addLink')}
          </button>
        )}
      </div>
      <p className="field-hint">{t('graphHint')}</p>
      <SelectField label={t('direction')} value={direction} onChange={(v) => choose(v as AssetDirection)}>
        {assetDirections.map((code) => (
          <option key={code} value={code}>
            {t(code)}
          </option>
        ))}
      </SelectField>
      <GraphRows key={direction} asset={asset} direction={direction} open={open} edit={setEditor} />
      {editor && <LinkEditor schema={schema} editor={editor} close={() => setEditor(undefined)} />}
    </section>
  )
}
