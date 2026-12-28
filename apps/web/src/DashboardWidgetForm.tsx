import { useQuery } from '@tanstack/react-query'
import { Check, Plus } from 'lucide-react'
import { useState } from 'react'
import type { BoardRef } from '../../../packages/contracts/src/boards.js'
import type { DashboardWidget } from '../../../packages/contracts/src/dashboards.js'
import { MeasureFields } from './AnalyticsForm'
import { groupingFor, widgetDraft, widgetTypes, type Shape } from './analytics-model'
import { analyticsText } from './analytics-text'
import { dashboardText } from './dashboard-text'
import { useText } from './locale'
import { useProjects } from './project-context'
import type { SavedFilter } from './read-models'
import { Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { usePages, useSite } from './work-context'

function Sources({ value, set }: { value: DashboardWidget; set: (v: DashboardWidget) => void }) {
  const { key, api } = useSite()
  const t = useText(dashboardText)
  const [initial] = useState(value)
  const [home, chooseHome] = useState<string>()
  const projects = useProjects()
  const source = value.source_type
  const board = source === 'BOARD'
  const resource = '/boards/' + initial.source_id
  const current = useQuery({
    queryKey: [...key, resource],
    queryFn: ({ signal }) => api.request<BoardRef>(resource, { signal }),
    enabled: board && initial.source_type === 'BOARD' && home === undefined,
  })
  const project = board ? (home ?? current.data?.home_project_id ?? '') : value.source_id
  const boards = usePages<BoardRef>('/projects/' + project + '/boards?limit=100', board && !!project)
  const filters = usePages<SavedFilter>('/filters?limit=100', source === 'FILTER')
  return (
    <fieldset className="dashboard-box">
      <legend>{t('source')}</legend>
      <div className="dashboard-fields">
        <label className="field">
          {t('source')}
          <select
            className="control"
            value={source}
            onChange={(e) => {
              const type = e.target.value as DashboardWidget['source_type']
              chooseHome(source === 'FILTER' ? '' : project)
              set({
                ...value,
                source_type: type,
                source_id: type === 'PROJECT' && source === 'BOARD' ? project : '',
              })
            }}
          >
            <option value="PROJECT">{t('project')}</option>
            <option value="BOARD">{t('board')}</option>
            <option value="FILTER">{t('filterSource')}</option>
          </select>
        </label>
        {source !== 'FILTER' && (
          <label className="field">
            {t('project')}
            <select
              required
              className="control"
              value={project}
              onChange={(e) => {
                chooseHome(e.target.value)
                set({ ...value, source_id: board ? '' : e.target.value })
              }}
            >
              <option value="">{t('selectProject')}</option>
              {projects.items.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.key} · {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {board && (
          <label className="field">
            {t('board')}
            <select
              required
              className="control"
              value={value.source_id}
              disabled={!project || boards.isPending}
              onChange={(e) => set({ ...value, source_id: e.target.value })}
            >
              <option value="">{t('selectBoard')}</option>
              {boards.items.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {source === 'FILTER' && (
          <label className="field">
            {t('filterSource')}
            <select
              required
              className="control"
              value={value.source_id}
              onChange={(e) => set({ ...value, source_id: e.target.value })}
            >
              <option value="">{t('selectFilter')}</option>
              {filters.items.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {source !== 'FILTER' &&
        (projects.isError ? (
          <Problem reason={projects.error} retry={() => void projects.refetch()} />
        ) : (
          <More list={projects} />
        ))}
      {board && current.isError && home === undefined && (
        <Problem reason={current.error} retry={() => void current.refetch()} />
      )}
      {board &&
        !!project &&
        (boards.isError ? (
          <Problem reason={boards.error} retry={() => void boards.refetch()} />
        ) : (
          <More list={boards} />
        ))}
      {source === 'FILTER' &&
        (filters.isError ? (
          <Problem reason={filters.error} retry={() => void filters.refetch()} />
        ) : (
          <More list={filters} />
        ))}
    </fieldset>
  )
}

export function DashboardWidgetForm({
  current,
  projectId,
  close,
  submit,
}: {
  current?: DashboardWidget
  projectId?: string
  close: () => void
  submit: (v: DashboardWidget) => void
}) {
  const t = useText(dashboardText),
    a = useText(analyticsText)
  const [value, set] = useState(() => current ?? widgetDraft(projectId))
  const [days, range] = useState(String(value.days))
  const ready =
    !!value.source_id && !!value.title.trim() && Number.isInteger(+days) && +days > 0 && +days <= 3660
  const action = current ? 'editWidget' : 'addWidget'
  return (
    <Dialog size="wide" title={t(action)} onClose={close}>
      <form
        className="dialog-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (ready)
            submit({
              ...value,
              title: value.title.trim(),
              filter_jql: value.filter_jql?.trim() || undefined,
              days: Number(days),
            })
        }}
      >
        <div className="dashboard-fields">
          <label className="field">
            {t('title')}
            <input
              data-focus
              required
              maxLength={160}
              className="control"
              value={value.title}
              onChange={(e) => set({ ...value, title: e.target.value })}
            />
          </label>
          <label className="field">
            {t('widget')}
            <select
              className="control"
              value={value.type}
              onChange={(e) => {
                const type = e.target.value as Shape
                set({
                  ...value,
                  type,
                  group_fields: groupingFor(type, value.group_fields),
                  metric: type === 'TABLE' || type === 'ACTIVITY' ? 'COUNT' : value.metric,
                })
              }}
            >
              {widgetTypes.map((kind) => (
                <option key={kind} value={kind}>
                  {t(kind)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <Sources value={value} set={set} />
        <div className="dashboard-fields">
          <MeasureFields
            shape={value.type}
            settings={value}
            set={(s) =>
              set({
                ...value,
                group_fields: s.group_fields ?? [],
                metric: s.metric ?? 'COUNT',
                period: s.period ?? 'ALL',
                overdue: s.overdue,
              })
            }
          />
          <label className="field">
            {t('days')}
            <input
              className="control"
              type="number"
              min={1}
              max={3660}
              required
              value={days}
              onChange={(e) => range(e.target.value)}
            />
          </label>
        </div>
        <label className="field">
          {a('filter')}
          <textarea
            className="control"
            rows={2}
            placeholder="statusCategory != Done"
            maxLength={8192}
            value={value.filter_jql ?? ''}
            onChange={(e) => set({ ...value, filter_jql: e.target.value })}
          />
        </label>
        <div className="dashboard-fields">
          {(['width', 'height'] as const).map((k) => (
            <label key={k} className="field">
              {t(k)}
              <select
                className="control"
                value={value[k]}
                onChange={(e) => set({ ...value, [k]: Number(e.target.value) })}
              >
                {Array.from({ length: k === 'width' ? 12 : 8 }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <p className="muted small">{t('widthHint')}</p>
        <div className="dialog-actions">
          <Cancel onClick={close} />
          <Submit busy={false} disabled={!ready} icon={current ? Check : Plus}>
            {t(current ? 'saveWidget' : 'addWidget')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
