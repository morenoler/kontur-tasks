import { ArrowDown, ArrowUp, Check, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { ViewRecord, ViewLayout, ViewKind } from '../../../packages/contracts/src/views.js'
import { viewColumns, viewGroups, viewSorts } from '../../../packages/contracts/src/view-layout'
import { useCommand, useSite, usePages, useInvalidate } from './work-context'
import { useText } from './locale'
import { viewText } from './view-text'
import { Dialog, Cancel, Submit, Problem, More, requireConfirmation } from './ui'
import { failure } from './identity'
import { Loading } from './frame'

type Props = {
  project: ProjectDetail
  kind: ViewKind
  initial?: ViewRecord
  sourceFilter?: string | null
  layout: ViewLayout
  close: () => void
  select: (id: string) => void
}
export default function ViewEditor({
  project,
  kind,
  initial: opened,
  sourceFilter,
  layout,
  close,
  select,
}: Props) {
  const t = useText(viewText)
  const { session, notify, api, key } = useSite()
  // A cache refresh must not silently rebase an open draft on a new revision.
  const [initial, setInitial] = useState(opened)
  const [name, setName] = useState(opened?.name ?? '')
  const [visibility, setVisibility] = useState(opened?.visibility ?? 'PRIVATE')
  const invalidate = useInvalidate()
  const owner = initial?.owner_id === session.user.id
  const admin = project.permissions.includes('project.configure')
  const mustCopy = !!initial && (!owner || (initial.visibility === 'PROJECT' && !admin))
  const [personal, setCopy] = useState(mustCopy)
  const copy = mustCopy || personal
  const [remove, setRemove] = useState(false)
  const [values, setValues] = useState(layout)
  const [filter, setFilter] = useState(initial?.filter_id ?? sourceFilter ?? '')
  const filters = usePages<{ name: string; id: string }>('/filters?limit=100')
  const command = useCommand<ViewRecord | undefined>(async (result) => {
    close()
    select(result?.id ?? '')
    notify(t(result ? 'saved' : 'removed'))
    await invalidate('/views', '/projects/' + project.id + '/views')
  })
  function change<K extends keyof ViewLayout>(key: K, value: ViewLayout[K]) {
    setValues((v) => ({ ...v, [key]: value }))
  }
  const columns = values.columns
  function reorder(index: number, by: number) {
    const next = columns.slice()
    const [item] = next.splice(index, 1)
    next.splice(index + by, 0, item!)
    change('columns', next)
  }
  const title = remove ? t('remove') : initial ? t('settings') : t('save')
  const item = '/views/' + initial?.id
  const disabled = command.isPending
  const stale = !!initial && failure(command.error).status === 412
  const fresh = useQuery({
    queryKey: [...key, item, 'conflict', initial?.version],
    enabled: stale,
    gcTime: 0,
    queryFn: ({ signal }) => api.request<ViewRecord>(item, { signal }),
  })
  const current = fresh.data
  const feedback = stale ? (
    <div className="conflict" role="alert">
      <strong>{t('stale')}</strong>
      {fresh.isError ? (
        <Problem reason={fresh.error} retry={() => void fresh.refetch()} />
      ) : !current ? (
        <Loading />
      ) : (
        <>
          <div>
            {t('latest')} {current.version} · {current.name} ·{' '}
            {t(current.visibility === 'PROJECT' ? 'shared' : 'private')}
          </div>
          <div>
            {t('filter')} ·{' '}
            {current.filter_id
              ? (filters.items.find((f) => f.id === current.filter_id)?.name ?? current.filter_id)
              : current.layout.jql || t('base')}
          </div>
          <div>
            {t('group')} · {t(current.layout.group_by)} · {t(current.layout.sort_by)} ·{' '}
            {t(current.layout.direction)}
          </div>
          {kind === 'LIST' ? (
            <div>
              {t('columns')} · {current.layout.columns.map((c) => t(c)).join(', ')}
            </div>
          ) : null}
          {(kind === 'CALENDAR' || kind === 'TIMELINE') && (
            <div>
              {t('layers')} ·{' '}
              {[current.layout.releases && t('releases'), current.layout.sprints && t('sprints')]
                .filter(Boolean)
                .join(', ') || '—'}
            </div>
          )}
          <button
            type="button"
            className="button"
            onClick={() => {
              setInitial(current)
              command.reset()
            }}
          >
            {t('keepDraft')}
          </button>
        </>
      )}
    </div>
  ) : (
    command.isError && <Problem reason={command.error} />
  )
  if (remove)
    return (
      <Dialog title={title} onClose={() => setRemove(false)} busy={disabled} size="small">
        <form
          className="dialog-form"
          onKeyDown={requireConfirmation}
          onSubmit={(e) => {
            e.preventDefault()
            if (!disabled && !stale)
              command.mutate({ path: item, options: { method: 'DELETE', version: initial?.version } })
          }}
        >
          <strong>{initial?.name}</strong>
          <span>{t('confirm')}</span>
          {feedback}
          <div className="dialog-actions">
            <Cancel disabled={disabled} onClick={() => setRemove(false)} />
            <Submit busy={disabled} disabled={stale} danger>
              {title}
            </Submit>
          </div>
        </form>
      </Dialog>
    )
  return (
    <Dialog title={title} onClose={close} busy={disabled}>
      <form
        className="dialog-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (disabled || stale || !columns.length) return
          const form = new FormData(e.currentTarget)
          const data = {
            name: String(form.get('name')).trim(),
            kind,
            filter_id: filter || null,
            visibility: copy ? 'PRIVATE' : String(form.get('visibility') ?? 'PRIVATE'),
            layout: {
              ...values,
              jql: !filter ? String(form.get('jql') ?? '').trim() || undefined : undefined,
            },
          }
          if (initial)
            command.mutate({
              path: item,
              options: { method: 'PATCH', version: initial.version, body: { ...data, personal_copy: copy } },
            })
          else
            command.mutate({
              path: '/views',
              options: { method: 'POST', body: { ...data, project_id: project.id } },
            })
        }}
      >
        <label className="field">
          {t('title')}
          <input
            name="name"
            className="control"
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {mustCopy ? (
          <p className="note">{t('saveCopy')}</p>
        ) : (
          <>
            {initial?.visibility === 'PROJECT' && (
              <label className="view-check">
                <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />
                {t('copy')}
              </label>
            )}
            {admin && !copy && (
              <label className="field">
                {t('visibility')}
                <select
                  className="control"
                  name="visibility"
                  value={visibility}
                  onChange={(e) => setVisibility(e.target.value === 'PROJECT' ? 'PROJECT' : 'PRIVATE')}
                >
                  <option value="PRIVATE">{t('private')}</option>
                  <option value="PROJECT">{t('shared')}</option>
                </select>
              </label>
            )}
          </>
        )}
        <label className="field">
          {t('filter')}
          <select className="control" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">{t('custom')}</option>
            {filter && !filters.items.some((r) => r.id === filter) && (
              <option value={filter}>{t('filter')}</option>
            )}
            {filters.items.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <More list={filters} />
        {filters.isError && <Problem reason={filters.error} />}
        {!filter ? (
          <label className="field">
            {t('custom')}
            <textarea
              rows={2}
              name="jql"
              className="control"
              spellCheck={false}
              placeholder={'project = ' + project.key}
              maxLength={8192}
              value={values.jql ?? ''}
              onChange={(e) => change('jql', e.target.value)}
            />
            <small className="muted">{t('projectOnly')}</small>
          </label>
        ) : (
          <small className="muted">{t('sharedFilter')}</small>
        )}
        <div className="view-pair">
          <label className="field">
            {t('sort')}
            <select
              className="control"
              value={values.sort_by}
              onChange={(e) => change('sort_by', e.target.value as ViewLayout['sort_by'])}
            >
              {viewSorts.map((k) => (
                <option key={k} value={k}>
                  {t(k)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            {t('direction')}
            <select
              className="control"
              value={values.direction}
              onChange={(e) => change('direction', e.target.value as ViewLayout['direction'])}
            >
              {(['ASC', 'DESC'] as const).map((k) => (
                <option key={k} value={k}>
                  {t(k)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          {t('group')}
          <select
            className="control"
            value={values.group_by}
            onChange={(e) => change('group_by', e.target.value as ViewLayout['group_by'])}
          >
            {viewGroups.map((k) => (
              <option key={k} value={k}>
                {t(k)}
              </option>
            ))}
          </select>
        </label>
        {(kind === 'LIST' || kind === 'SUMMARY') && (
          <fieldset className="view-columns">
            <legend>{t('columns')}</legend>
            {[...columns, ...viewColumns.filter((v) => !columns.includes(v))].map((col, index) => {
              const selected = columns.includes(col)
              return (
                <div key={col}>
                  <label className="view-check">
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={selected && columns.length === 1}
                      onChange={() =>
                        change('columns', selected ? columns.filter((v) => v !== col) : [...columns, col])
                      }
                    />
                    {t(col)}
                  </label>
                  {selected && (
                    <>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={t('first') + ' · ' + t(col)}
                        disabled={!index}
                        onClick={() => reorder(index, -1)}
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={t('last') + ' · ' + t(col)}
                        disabled={index === columns.length - 1}
                        onClick={() => reorder(index, 1)}
                      >
                        <ArrowDown size={14} />
                      </button>
                    </>
                  )}
                </div>
              )
            })}
          </fieldset>
        )}
        {feedback}
        <div className="dialog-actions">
          {owner && (
            <button
              type="button"
              disabled={disabled}
              className="icon-button"
              aria-label={t('remove')}
              title={t('remove')}
              onClick={() => {
                command.reset()
                setRemove(true)
              }}
            >
              <Trash2 size={16} />
            </button>
          )}
          <Cancel disabled={disabled} onClick={close} />
          <Submit icon={Check} busy={disabled} disabled={stale}>
            {copy ? t('copy') : initial ? t('change') : t('save')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
