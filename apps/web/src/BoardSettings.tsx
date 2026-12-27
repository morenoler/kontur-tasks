import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import type { BoardInput, BoardLayout, BoardRef, BoardView } from '../../../packages/contracts/src/boards.js'
import type { Status } from '../../../packages/contracts/src/types.js'
import { useText } from './locale'
import { useCatalogLabel } from './project-context'
import { boardText } from './board-text'
import { issueText } from './issue-text'
import { boardDraft, mappedColumns } from './board-model'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import { Dialog, Cancel, Submit, More, Problem, requireConfirmation } from './ui'
import type { SavedFilter } from './read-models'
import { failure } from './identity'
import './styles/board-settings.css'

const cardFields = [
  'type',
  'priority',
  'assignee',
  'due_date',
  'labels',
  'points',
  'remaining_seconds',
] as const

function Reorder<T>({
  items,
  index,
  update,
  fixed = false,
  min = 0,
}: {
  items: T[]
  index: number
  update: (next: T[]) => void
  fixed?: boolean
  min?: number
}) {
  const t = useText(boardText)
  const limit = items.length - (fixed ? 2 : 1)
  function move(delta: number) {
    const next = items.slice()
    const [item] = next.splice(index, 1)
    next.splice(index + delta, 0, item!)
    update(next)
  }
  return (
    <div className="board-order">
      <button
        type="button"
        className="icon-button"
        aria-label={t('up') + ' ' + (index + 1)}
        disabled={!index || index > limit}
        onClick={() => move(-1)}
      >
        <ArrowUp size={16} />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label={t('down') + ' ' + (index + 1)}
        disabled={index >= limit}
        onClick={() => move(1)}
      >
        <ArrowDown size={16} />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label={t('remove') + ' ' + (index + 1)}
        disabled={items.length <= min || index > limit}
        onClick={() => update(items.filter((_, i) => i !== index))}
      >
        <Trash2 size={16} />
      </button>
    </div>
  )
}

function Rules({
  items,
  lanes,
  update,
}: {
  items: BoardInput['quick_filters']
  lanes?: boolean
  update: (next: BoardInput['quick_filters']) => void
}) {
  const t = useText(boardText)
  return (
    <section className="board-options">
      <h3>{t(lanes ? 'swimlanes' : 'quick')}</h3>
      {lanes && <p className="muted">{t('laneHint')}</p>}
      {items.map((rule, i) => {
        const change = (entry: Partial<typeof rule>) =>
          update(items.map((r, n) => (n === i ? { ...r, ...entry } : r)))
        return (
          <div key={rule.id ?? i} className="board-rule">
            <label className="field">
              {t(lanes ? 'lane' : 'filter')} {i + 1}
              <input
                className="control"
                required
                maxLength={120}
                value={rule.name}
                onChange={(e) => change({ name: e.target.value })}
              />
            </label>
            <label className="field">
              {t(lanes ? 'laneQuery' : 'query')} {i + 1}
              <input
                className="control"
                required
                maxLength={8192}
                placeholder="assignee = currentUser()"
                value={rule.query}
                onChange={(e) => change({ query: e.target.value })}
              />
            </label>
            <Reorder items={items} update={update} index={i} />
          </div>
        )
      })}
      <button
        className="button"
        type="button"
        disabled={items.length >= (lanes ? 16 : 24)}
        onClick={() => update([...items, { name: '', query: '' }])}
      >
        <Plus size={15} />
        {t(lanes ? 'addLane' : 'addFilter')}
      </button>
    </section>
  )
}

function Columns({
  columns,
  statuses,
  update,
}: {
  columns: BoardInput['columns']
  statuses: Status[]
  update: (next: BoardInput['columns']) => void
}) {
  const t = useText(boardText)
  const label = useCatalogLabel()
  const last = columns.length - 1
  function add() {
    const next = columns.slice()
    next.splice(last, 0, { name: '', wip_min: null, wip_max: null, include_subtasks: true, status_ids: [] })
    update(next)
  }
  return (
    <>
      <section className="board-options">
        <h3>{t('headings')}</h3>
        {columns.map((col, i) => {
          const edit = (values: Partial<typeof col>) =>
            update(columns.map((c, n) => (n === i ? { ...c, ...values } : c)))
          return (
            <div className="board-limit" key={col.id ?? i}>
              <label className="field">
                {t('column')} {i + 1}
                <input
                  className="control"
                  maxLength={120}
                  required
                  value={col.name}
                  onChange={(e) => edit({ name: e.target.value, name_en: e.target.value })}
                />
              </label>
              {(['wip_min', 'wip_max'] as const).map((key) => (
                <label key={key} className="field">
                  {t(key === 'wip_min' ? 'min' : 'max')}
                  <span className="sr-only"> {i + 1}</span>
                  <input
                    type="number"
                    className="control"
                    min={key === 'wip_max' ? (col.wip_min ?? 0) : 0}
                    max={2147483647}
                    placeholder="—"
                    aria-label={t(key === 'wip_min' ? 'min' : 'max') + ' ' + (i + 1)}
                    value={col[key] ?? ''}
                    onChange={(e) => edit({ [key]: e.target.value === '' ? null : e.target.valueAsNumber })}
                  />
                </label>
              ))}
              <label className="check">
                <input
                  type="checkbox"
                  checked={col.include_subtasks}
                  onChange={(e) => edit({ include_subtasks: e.target.checked })}
                />
                {t('include')}
              </label>
              <Reorder items={columns} index={i} update={update} fixed min={2} />
            </div>
          )
        })}
        <button className="button" type="button" disabled={columns.length >= 32} onClick={add}>
          <Plus size={15} />
          {t('addColumn')}
        </button>
      </section>
      <section className="board-options">
        <h3>{t('mapping')}</h3>
        <p className="muted">{t('done')}</p>
        <div className="grid-pair">
          {statuses.map((s) => {
            const index = columns.findIndex((c) => c.status_ids.includes(s.id))
            const done = s.category === 'DONE'
            return (
              <label key={s.id} className="field">
                {label(s)}
                <select
                  className="control"
                  disabled={done}
                  value={index < 0 ? '' : index}
                  aria-label={t('column') + ' · ' + label(s)}
                  onChange={(e) =>
                    update(
                      columns.map((c, n) => ({
                        ...c,
                        status_ids:
                          String(n) === e.target.value
                            ? [...c.status_ids, s.id]
                            : c.status_ids.filter((id) => id !== s.id),
                      })),
                    )
                  }
                >
                  {!done && <option value="">{t('unmapped')}</option>}
                  {columns.map(
                    (c, n) =>
                      (n === last) === done && (
                        <option key={n} value={n}>
                          {c.name || t('column') + ' ' + (n + 1)}
                        </option>
                      ),
                  )}
                </select>
              </label>
            )
          })}
        </div>
      </section>
    </>
  )
}

export default function BoardSettings({
  initial,
  current,
  create,
  close,
  saved,
}: {
  initial: BoardView
  current: BoardView
  create: boolean
  close: () => void
  saved: (id: string) => void
}) {
  const t = useText(boardText)
  const task = useText(issueText)
  const { api, key } = useSite()
  const [draft, setDraft] = useState(() => boardDraft(initial, create))
  const [version, setVersion] = useState(initial.version)
  const invalidate = useInvalidate()
  const update = (patch: Partial<BoardInput>) => setDraft((prev) => ({ ...prev, ...patch }))
  const layout = draft.layout
  const display = (patch: Partial<BoardLayout>) => update({ layout: { ...layout, ...patch } })
  const filters = usePages<SavedFilter>('/filters')
  const root = '/projects/' + initial.home_project_id
  const path = root + '/board-statuses' + (draft.filter_id ? '?filter_id=' + draft.filter_id : '')
  const catalog = useQuery({
    queryKey: [...key, path],
    queryFn: ({ signal }) => api.request<{ statuses: Status[] }>(path, { signal }),
  })
  const refresh = () => invalidate('/boards/', '/projects', '/home', '/audit')
  const save = useCommand<BoardRef>(async (result) => {
    await refresh()
    saved(result.id)
  })
  const stale = !create && (version !== current.version || failure(save.error).status === 412)
  const columns = mappedColumns(draft.columns, catalog.data?.statuses ?? [])
  const unavailable = !catalog.isSuccess || (layout.swimlanes === 'QUERY' && !layout.lanes.length)
  function submit() {
    if (save.isPending || stale || unavailable) return
    save.mutate(
      {
        path: create ? '/boards' : '/boards/' + initial.id,
        options: {
          method: create ? 'POST' : 'PUT',
          version: create ? undefined : version,
          body: { ...draft, columns },
        },
      },
      { onError: () => void refresh() },
    )
  }
  return (
    <Dialog title={t(create ? 'create' : 'configure')} size="wide" onClose={close} busy={save.isPending}>
      <form
        className="dialog-form board-settings"
        onKeyDownCapture={stale ? requireConfirmation : undefined}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="grid-pair">
          <label className="field">
            {t('name')}
            <input
              data-focus
              className="control"
              value={draft.name}
              required
              maxLength={120}
              onChange={(e) => update({ name: e.target.value })}
            />
          </label>
          <label className="field">
            {t('source')}
            <select
              className="control"
              value={draft.filter_id ?? ''}
              onChange={(e) =>
                update({
                  filter_id: e.target.value || null,
                  project_id: e.target.value ? null : initial.home_project_id,
                })
              }
            >
              <option value="">{t('project')}</option>
              {draft.filter_id && !filters.items.some((f) => f.id === draft.filter_id) && (
                <option value={draft.filter_id}>{t('filter')}</option>
              )}
              {filters.items.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            {t('kind')}
            <select
              className="control"
              value={draft.kind}
              onChange={(e) => {
                const kind = e.target.value as BoardInput['kind']
                update({
                  kind,
                  layout: { ...layout, backlog: kind === 'KANBAN' && layout.backlog },
                  parallel_sprints: kind === 'SCRUM' && draft.parallel_sprints,
                })
              }}
            >
              {(['BASIC', 'KANBAN', 'SCRUM'] as const).map((k) => (
                <option key={k} value={k}>
                  {t(k)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            {t('estimate_unit')}
            <select
              className="control"
              value={draft.estimate_unit}
              onChange={(e) => update({ estimate_unit: e.target.value as BoardInput['estimate_unit'] })}
            >
              {(['POINTS', 'SECONDS', 'COUNT'] as const).map((k) => (
                <option key={k} value={k}>
                  {t(k)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {filters.isError && <Problem reason={filters.error} />}
        <More list={filters} />
        {draft.kind === 'KANBAN' && (
          <label className="check">
            <input
              type="checkbox"
              checked={layout.backlog}
              onChange={(e) => display({ backlog: e.target.checked })}
            />
            {t('enableBacklog')}
          </label>
        )}
        {draft.kind === 'SCRUM' && (
          <label className="check">
            <input
              type="checkbox"
              checked={draft.parallel_sprints}
              onChange={(e) => update({ parallel_sprints: e.target.checked })}
            />
            {t('parallel_sprints')}
          </label>
        )}
        {catalog.isError && <Problem reason={catalog.error} retry={() => void catalog.refetch()} />}
        {catalog.data && (
          <Columns
            columns={columns}
            statuses={catalog.data.statuses}
            update={(next) => update({ columns: next })}
          />
        )}
        <section className="board-options">
          <h3>{t('cards')}</h3>
          <div className="board-checks">
            {cardFields.map((field) => (
              <label key={field} className="check">
                <input
                  type="checkbox"
                  checked={layout.card_fields.includes(field)}
                  onChange={(e) =>
                    display({
                      card_fields: e.target.checked
                        ? [...layout.card_fields, field]
                        : layout.card_fields.filter((k) => k !== field),
                    })
                  }
                />
                {task(field === 'priority' ? 'priority_id' : field === 'assignee' ? 'assignee_id' : field)}
              </label>
            ))}
          </div>
          <div className="grid-pair">
            <label className="field">
              {t('color')}
              <select
                className="control"
                value={layout.color_by}
                onChange={(e) => display({ color_by: e.target.value as BoardLayout['color_by'] })}
              >
                {(['NONE', 'TYPE', 'PRIORITY', 'ASSIGNEE'] as const).map((k) => (
                  <option key={k} value={k}>
                    {t(k)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {t('swimlanes')}
              <select
                className="control"
                value={layout.swimlanes}
                onChange={(e) => display({ swimlanes: e.target.value as BoardLayout['swimlanes'] })}
              >
                {(['NONE', 'ASSIGNEE', 'EPIC', 'QUERY'] as const).map((k) => (
                  <option key={k} value={k}>
                    {t(k)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>
        {(layout.swimlanes === 'QUERY' || !!layout.lanes.length) && (
          <Rules lanes items={layout.lanes} update={(lanes) => display({ lanes })} />
        )}
        <Rules items={draft.quick_filters} update={(quick_filters) => update({ quick_filters })} />
        {stale && (
          <div className="note" role="alert">
            {t('stale')}
            <button
              className="button"
              type="button"
              disabled={current.version === version || save.isPending}
              onClick={() => {
                setDraft(boardDraft(current, false))
                setVersion(current.version)
                save.reset()
              }}
            >
              {t('refresh')}
            </button>
          </div>
        )}
        {save.isError && !stale && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={stale || unavailable}>
            {t('save')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
