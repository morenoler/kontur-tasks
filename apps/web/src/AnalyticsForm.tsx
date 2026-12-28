import { useState } from 'react'
import type { Metric, GroupField, ReportSettings } from '../../../packages/contracts/src/analytics.js'
import type { Release } from '../../../packages/contracts/src/releases.js'
import type { ReportQuery } from '../../../packages/contracts/src/reports.js'
import { fields, metrics, type Shape } from './analytics-model'
import { analyticsText } from './analytics-text'
import { Loading } from './frame'
import { useText } from './locale'
import { useProject } from './project-context'
import type { ReportSource } from './ReportButton'
import { useSearch } from './search-query'
import { More, Problem } from './ui'
import { usePages } from './work-context'

function EpicField({ id, value, set }: { id: string; value?: string; set: (value: string) => void }) {
  const t = useText(analyticsText)
  const project = useProject(id)
  const types = project.data?.types.filter((r) => r.level === 1).map((r) => JSON.stringify(r.code)) ?? []
  const query =
    project.data && types.length
      ? 'project = ' + JSON.stringify(project.data.key) + ' AND type IN (' + types.join(', ') + ')'
      : ''
  const epics = useSearch(query, !!query)
  if (project.isError) return <Problem reason={project.error} retry={() => void project.refetch()} />
  if (epics.isError) return <Problem reason={epics.error} retry={() => void epics.refetch()} />
  if (project.isPending || (!!query && epics.isPending)) return <Loading />
  return (
    <div className="analytics-lookup">
      <label className="field">
        {t('epic')}
        <select className="control" required value={value ?? ''} onChange={(e) => set(e.target.value)}>
          <option value="">{t(epics.items.length ? 'choose' : 'nothing')}</option>
          {epics.items.map((r) => (
            <option key={r.id} value={r.id}>
              {r.key} · {r.summary}
            </option>
          ))}
        </select>
      </label>
      <More list={epics} />
    </div>
  )
}
function ReleaseField({ id, value, set }: { id: string; value?: string; set: (value: string) => void }) {
  const t = useText(analyticsText)
  const [archived, show] = useState(false)
  const releases = usePages<Release>('/projects/' + id + '/releases?archived=' + archived)
  if (releases.isError) return <Problem reason={releases.error} retry={() => void releases.refetch()} />
  return (
    <div className="analytics-lookup">
      <label className="field">
        {t('release')}
        <select
          className="control"
          required
          disabled={releases.isPending}
          value={value ?? ''}
          onChange={(e) => set(e.target.value)}
        >
          <option value="">{t(releases.isPending || releases.items.length ? 'choose' : 'nothing')}</option>
          {releases.items
            .filter((r) => !r.merged_into_id)
            .map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
        </select>
      </label>
      <More list={releases} />
      <label className="analytics-check">
        <input
          type="checkbox"
          checked={archived}
          onChange={(e) => {
            set('')
            show(e.target.checked)
          }}
        />
        {t('archived')}
      </label>
    </div>
  )
}
export function MeasureFields({
  settings,
  set,
  shape,
}: {
  settings: ReportSettings
  set: (v: ReportSettings) => void
  shape?: Shape
}) {
  const t = useText(analyticsText)
  const includeGroups = !shape || ['BAR', 'PIE', 'MATRIX', 'LINE'].includes(shape)
  const chart = shape === 'MATRIX'
  const [first, second] = settings.group_fields ?? []
  const selectGroups = (groups: GroupField[]) => set({ ...settings, group_fields: groups })
  const includeMetric = shape !== 'ACTIVITY' && shape !== 'TABLE'
  return (
    <>
      {includeMetric && (
        <label className="field">
          {t('metric')}
          <select
            className="control"
            value={settings.metric ?? 'COUNT'}
            onChange={(e) => set({ ...settings, metric: e.target.value as Metric })}
          >
            {metrics.map((m) => (
              <option key={m} value={m}>
                {t(m)}
              </option>
            ))}
          </select>
        </label>
      )}
      {includeGroups && (
        <label className="field">
          {t(chart ? 'rows' : 'group')}
          <select
            className="control"
            value={first ?? ''}
            onChange={(e) => {
              const current = e.target.value as GroupField | ''
              if (!current) selectGroups([])
              else if (!second) selectGroups([current])
              else selectGroups([current, second === current ? first! : second])
            }}
          >
            {!shape && <option value="">{t('none')}</option>}
            {fields.map((g) => (
              <option key={g} value={g}>
                {t(g)}
              </option>
            ))}
          </select>
        </label>
      )}
      {first && (!shape || chart) && (
        <label className="field">
          {t(chart ? 'cols' : 'second')}
          <select
            className="control"
            value={second ?? ''}
            onChange={(e) => selectGroups(e.target.value ? [first, e.target.value as GroupField] : [first])}
          >
            {!shape && <option value="">{t('none')}</option>}
            {fields
              .filter((g) => g !== first)
              .map((g) => (
                <option key={g} value={g}>
                  {t(g)}
                </option>
              ))}
          </select>
        </label>
      )}
      <label className="field">
        {t('period')}
        <select
          className="control"
          value={settings.period ?? 'ALL'}
          onChange={(e) => set({ ...settings, period: e.target.value as ReportSettings['period'] })}
        >
          {(['ALL', 'CREATED', 'UPDATED'] as const).map((period) => (
            <option key={period} value={period}>
              {t(period === 'ALL' ? 'ALL' : period === 'CREATED' ? 'CREATEDperiod' : 'UPDATEDperiod')}
            </option>
          ))}
        </select>
      </label>
      <label className="analytics-check">
        <input
          type="checkbox"
          checked={!!settings.overdue}
          onChange={(e) => set({ ...settings, overdue: e.target.checked })}
        />
        {t('overdue')}
      </label>
    </>
  )
}
export function ReportFields({
  source,
  draft,
  update,
}: {
  source: ReportSource
  draft: ReportQuery
  update: (q: ReportQuery) => void
}) {
  const t = useText(analyticsText)
  const current = draft.settings ?? {}
  const set = (settings: ReportSettings) => update({ ...draft, settings })
  const ids = current.column_ids ?? []
  if (draft.report === 'DELIVERY')
    return (
      <div className="analytics-input">
        {(['service', 'environment'] as const).map((k) => (
          <label className="field" key={k}>
            {t(k)}
            <input
              className="control"
              maxLength={255}
              value={current[k] ?? ''}
              placeholder={k === 'service' ? 'checkout' : 'production'}
              required
              onChange={(e) => set({ ...current, [k]: e.target.value })}
            />
          </label>
        ))}
      </div>
    )
  return (
    <>
      {draft.report === 'CONTROL' && (
        <fieldset className="analytics-columns">
          <legend>{t('columns')}</legend>
          {source.columns?.map((c) => (
            <label className="analytics-check" key={c.id}>
              <input
                type="checkbox"
                checked={ids.includes(c.id)}
                onChange={(e) =>
                  set({ column_ids: e.target.checked ? [...ids, c.id] : ids.filter((id) => id !== c.id) })
                }
              />
              {c.name}
            </label>
          ))}
          {!ids.length && <span className="small muted">{t('chooseColumn')}</span>}
        </fieldset>
      )}
      {draft.report === 'EPIC' && (
        <EpicField id={source.id} value={current.epic_id} set={(epic_id) => set({ epic_id })} />
      )}
      {draft.report === 'RELEASE' && (
        <ReleaseField id={source.id} value={current.release_id} set={(release_id) => set({ release_id })} />
      )}
      {draft.report === 'CUSTOM' && (
        <div className="analytics-input">
          <MeasureFields settings={current} set={set} />
        </div>
      )}
      {source.kind !== 'SPRINT' && (
        <label className="field analytics-jql">
          {t('filter')}
          <input
            className="control"
            value={draft.filters?.jql ?? ''}
            maxLength={8192}
            placeholder="statusCategory != Done"
            onChange={(e) => update({ ...draft, filters: { ...draft.filters, jql: e.target.value } })}
          />
        </label>
      )}
    </>
  )
}
