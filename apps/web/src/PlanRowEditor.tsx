import { ArrowDown, ArrowUp } from 'lucide-react'
import { useState } from 'react'
import { planColumns, planLevels } from '../../../packages/contracts/src/plan-options.js'
import type { PlanIssue, PlanView, PlanChange } from '../../../packages/contracts/src/plans.js'
import { common, useText } from './locale'
import { usePlan, usePatchScenario } from './plan-data'
import { columnOrder, moveItem } from './plan-model'
import { planText } from './plan-text'
import { PlanForm, PlanPeriod, Proposal } from './PlanShared'

export const levelLabel = (level: number) =>
  level === 2 ? 'level2' : level === 1 ? 'level1' : level === 0 ? 'level0' : 'levelSub'
export function ViewEditor({ close }: { close: () => void }) {
  const t = useText(planText)
  const { plan, options } = usePlan()
  const save = usePatchScenario(close)
  const [view, set] = useState<PlanView>(save.initial.view)
  const [name, rename] = useState(save.initial.name)
  const patch = (value: Partial<PlanView>) => set({ ...view, ...value })
  const active = columnOrder(view.columns, options.teams_enabled)
  const valid =
    !!view.start_date &&
    !!view.end_date &&
    view.start_date <= view.end_date &&
    view.start_date >= plan.start_date &&
    view.end_date <= plan.end_date
  const changed =
    name.trim() !== save.initial.name || JSON.stringify(view) !== JSON.stringify(save.initial.view)
  return (
    <PlanForm
      title={t('settings')}
      size="wide"
      close={close}
      save={save}
      ready={changed && valid && !!active.length && !!view.levels.length && !!name.trim()}
      submit={() => save.patch({ view, name: name.trim() })}
    >
      <label className="field">
        {t('scenarioName')}
        <input
          className="control"
          required
          maxLength={120}
          value={name}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      <fieldset>
        <legend>{t('viewRange')}</legend>
        <PlanPeriod
          start={view.start_date}
          end={view.end_date}
          min={plan.start_date}
          max={plan.end_date}
          change={(start_date, end_date) => patch({ start_date, end_date })}
        />
        {!valid && <p className="note warning">{t('within')}</p>}
      </fieldset>
      <div className="plan-fields">
        <fieldset>
          <legend>{t('levels')}</legend>
          {planLevels.map((level) => (
            <label key={level} className="plan-check">
              <input
                type="checkbox"
                checked={view.levels.includes(level)}
                onChange={(e) =>
                  patch({
                    levels: e.target.checked
                      ? [...view.levels, level]
                      : view.levels.filter((l) => l !== level),
                  })
                }
              />
              {t(levelLabel(level))}
            </label>
          ))}
          {options.teams_enabled && (
            <label className="plan-check">
              <input
                type="checkbox"
                checked={view.group_by_team}
                onChange={(e) => patch({ group_by_team: e.target.checked })}
              />
              {t('group')}
            </label>
          )}
        </fieldset>
        <fieldset>
          <legend>{t('columns')}</legend>
          {[
            ...active,
            ...columnOrder(
              planColumns.filter((column) => !view.columns.includes(column)),
              options.teams_enabled,
            ),
          ].map((column, index) => {
            const on = active.includes(column)
            return (
              <div key={column} className="plan-line">
                <label className="plan-check">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) =>
                      patch({
                        columns: e.target.checked
                          ? [...view.columns, column]
                          : view.columns.filter((c) => c !== column),
                      })
                    }
                  />
                  {t(column)}
                </label>
                {on && (
                  <div className="plan-actions">
                    {([-1, 1] as const).map((d) => {
                      const Icon = d === 1 ? ArrowDown : ArrowUp
                      return (
                        <button
                          key={d}
                          className="icon-button"
                          disabled={index + d < 0 || index + d >= active.length}
                          type="button"
                          aria-label={t(d === 1 ? 'down' : 'up') + ' · ' + t(column)}
                          onClick={() => patch({ columns: moveItem(active, index, d) })}
                        >
                          <Icon size={15} aria-hidden />
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </fieldset>
      </div>
    </PlanForm>
  )
}
export function RowEditor({ item, close }: { item: PlanIssue; close: () => void }) {
  const { options, scenario } = usePlan()
  const t = useText(planText)
  const c = useText(common)
  const save = usePatchScenario(close)
  const [included, include] = useState(item.included)
  const [team, pick] = useState(item.team_id ?? '')
  const [initiative, parent] = useState(item.initiative_id ?? '')
  const [start, begin] = useState(item.start_date ?? '')
  const [end, finish] = useState(item.due_date ?? '')
  const diff: PlanChange = { issue_id: item.issue_id }
  if ((start || null) !== item.start_date) diff.start_date = start || null
  if ((end || null) !== item.due_date) diff.due_date = end || null
  if (item.included !== included) diff.included = included
  if (options.teams_enabled && (team || null) !== item.team_id) diff.team_id = team || null
  if (item.level === 1 && (initiative || null) !== item.initiative_id) diff.initiative_id = initiative || null
  const valid = !start || !end || start <= end
  return (
    <PlanForm
      title={c('edit') + ' · ' + item.key}
      close={close}
      ready={valid && Object.keys(diff).length > 1}
      save={save}
      submit={() => save.patch({ changes: [diff] })}
    >
      <b>{item.summary}</b>
      {item.stale && <p className="note warning">{t('staleHint')}</p>}
      <div>
        <small>{t('current')}</small>
        <Proposal value={item.current_values} />
      </div>
      <label className="plan-check">
        <input type="checkbox" checked={included} onChange={(e) => include(e.target.checked)} />
        {t('include')}
      </label>
      <div className="plan-fields">
        <label className="field">
          {t('start')}
          <input className="control" type="date" value={start} onChange={(e) => begin(e.target.value)} />
        </label>
        <label className="field">
          {t('due')}
          <input
            className="control"
            type="date"
            min={start}
            value={end}
            onChange={(e) => finish(e.target.value)}
          />
        </label>
      </div>
      {!valid && <p className="note warning">{t('dateOrder')}</p>}
      {options.teams_enabled && (
        <>
          <label className="field">
            {t('TEAM')}
            <select className="control" value={team} onChange={(e) => pick(e.target.value)}>
              <option value="">{t('unassigned')}</option>
              {options.teams
                .filter((candidate) => item.team_ids.includes(candidate.id))
                .map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </option>
                ))}
            </select>
          </label>
          <p className="muted small">{t('teamHint')}</p>
        </>
      )}
      {item.level === 1 && (
        <label className="field">
          {t('level2')}
          <select className="control" value={initiative} onChange={(e) => parent(e.target.value)}>
            <option value="">{t('noInitiative')}</option>
            {scenario.initiatives.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </PlanForm>
  )
}
