import { calendarPeriod, calendarDay } from './display-format'
import { DateSpan } from './DayStamp'
import { useState } from 'react'
import type { PlanCapacity, PlanRelease } from '../../../packages/contracts/src/plans.js'
import { useText, useLocale, common } from './locale'
import { usePatchScenario, usePlan } from './plan-data'
import { sprintDays, weekOf } from './plan-model'
import { planText } from './plan-text'
import { PlanForm } from './PlanShared'

export function CapacityForm({ current, close }: { current?: PlanCapacity; close: () => void }) {
  const t = useText(planText)
  const { locale } = useLocale()
  const { options, plan } = usePlan()
  const save = usePatchScenario(close)
  const choices = options.teams.filter((team) =>
    options.boards.some((b) => b.id === team.board_id && b.kind !== 'BASIC'),
  )
  const [id, select] = useState(current?.team_id ?? '')
  const [sprint, pick] = useState(current?.sprint_id ?? '')
  const [date, choose] = useState(current?.period_start ?? '')
  const [unit, change] = useState<PlanCapacity['unit']>(current?.unit ?? 'POINTS')
  const [limit, enter] = useState(String(current?.capacity ?? ''))
  const team = choices.find((row) => row.id === id)
  const board = options.boards.find((b) => b.id === team?.board_id)
  const fixed = board?.kind === 'KANBAN'
  const sprints = options.sprints
    .filter((s) => s.board_id === board?.id)
    .map((s) => ({ ...s, ...sprintDays(s, plan.timezone) }))
    .filter((s) => s.period_start >= plan.start_date && s.period_end <= plan.end_date)
  const chosen = sprints.find((s) => s.id === sprint)
  const dates =
    fixed && date
      ? weekOf(date)
      : chosen
        ? { period_start: chosen.period_start, period_end: chosen.period_end }
        : null
  const periods = save.initial.capacities
  const intersects =
    dates &&
    (dates.period_start < plan.start_date ||
      dates.period_end > plan.end_date ||
      periods.some(
        (p) =>
          p !== current &&
          p.team_id === id &&
          p.period_start <= dates.period_end &&
          p.period_end >= dates.period_start,
      ))
  const actual = fixed ? 'SECONDS' : unit
  const amount = Number(limit.replace(',', '.'))
  const valid =
    /^\d+(?:[.,]\d{1,2})?$/.test(limit) &&
    amount <= 9999999999.99 &&
    (actual !== 'SECONDS' || Number.isInteger(amount))
  const ready = !!board && valid && !!dates && !intersects && (!fixed || date === dates.period_start)
  function submit() {
    if (!board || !dates || !ready) return
    const next: PlanCapacity = {
      team_id: id,
      board_id: board.id,
      unit: actual,
      capacity: amount,
      ...dates,
      sprint_id: fixed ? null : sprint,
    }
    save.patch({
      capacities: current ? periods.map((item) => (item === current ? next : item)) : [...periods, next],
    })
  }
  return (
    <PlanForm
      title={t(current ? 'editPeriod' : 'newPeriod')}
      close={close}
      save={save}
      ready={ready}
      submit={submit}
    >
      <p className="small muted">{t('periodHint')}</p>
      {!choices.length && <p className="note warning">{t('needBoard')}</p>}
      <label className="field">
        {t('TEAM')}
        <select
          className="control"
          required
          value={id}
          onChange={(e) => {
            select(e.target.value)
            pick('')
            choose('')
          }}
        >
          <option value="">{t('choose')}</option>
          {choices.map((team) => (
            <option key={team.id} value={team.id}>
              {team.name}
            </option>
          ))}
        </select>
      </label>
      {board && (
        <>
          <p className="muted small">
            {board.name} · {board.kind}
          </p>
          {fixed ? (
            <label className="field">
              {t('monday')}
              <input
                className="control"
                type="date"
                min={plan.start_date}
                max={plan.end_date}
                required
                value={date}
                onChange={(e) => choose(e.target.value ? weekOf(e.target.value).period_start : '')}
              />
            </label>
          ) : (
            <>
              <label className="field">
                {t('sprint')}
                <select className="control" required value={sprint} onChange={(e) => pick(e.target.value)}>
                  <option value="">{t('choose')}</option>
                  {sprints.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · {calendarPeriod(s.period_start, s.period_end, locale)}
                    </option>
                  ))}
                </select>
              </label>
              {!sprints.length && <p className="note warning">{t('noSprints')}</p>}
            </>
          )}
          {dates && (
            <p className="small muted">
              <DateSpan start={dates.period_start} end={dates.period_end} /> · {plan.timezone}
            </p>
          )}
          {intersects && (
            <p className="note warning" role="alert">
              {t('overlap')}
            </p>
          )}
          <div className="plan-fields">
            <label className="field">
              {t('unit')}
              <select
                className="control"
                disabled={fixed}
                value={actual}
                onChange={(e) => change(e.target.value as PlanCapacity['unit'])}
              >
                <option value="POINTS">{t('POINTS')}</option>
                <option value="SECONDS">{t('SECONDS')}</option>
              </select>
            </label>
            <label className="field">
              {t('capacity')}
              <input
                className="control"
                type="number"
                min={0}
                step={actual === 'POINTS' ? 0.01 : 1}
                value={limit}
                required
                onChange={(e) => enter(e.target.value)}
              />
            </label>
          </div>
        </>
      )}
    </PlanForm>
  )
}
export function ReleaseForm({ current, close }: { current?: PlanRelease; close: () => void }) {
  const { options, plan } = usePlan()
  const available = options.releases.filter(
    (r) => !plan.project_ids || plan.project_ids.includes(r.project_id),
  )
  const t = useText(planText)
  const { locale } = useLocale()
  const save = usePatchScenario(close)
  const [name, rename] = useState(current?.name ?? '')
  const [date, choose] = useState(current?.target_date ?? '')
  const [ids, select] = useState(current?.release_ids ?? [])
  const prior = save.initial.releases
  const projects = new Map(options.projects.map((p) => [p.id, p]))
  function submit() {
    const next = { name: name.trim(), target_date: date || null, release_ids: ids }
    save.patch({
      releases: current
        ? prior.map((row) => (row.id === current.id ? { ...row, ...next } : row))
        : [...prior, next],
    })
  }
  return (
    <PlanForm
      title={t(current ? 'editRelease' : 'newRelease')}
      close={close}
      save={save}
      ready={!!name.trim() && ids.length > 0 && ids.length <= 500}
      submit={submit}
    >
      <p className="small muted">{t('releaseHint')}</p>
      <label className="field">
        {t('releaseName')}
        <input
          className="control"
          required
          data-focus
          maxLength={120}
          value={name}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      <label className="field">
        {t('releaseDate')}
        <input className="control" type="date" value={date} onChange={(e) => choose(e.target.value)} />
      </label>
      <fieldset>
        <legend>
          {t('local')} · {ids.length} / 500
        </legend>
        <div className="plan-options">
          {available.map((r) => (
            <label key={r.id} className="plan-check">
              <input
                type="checkbox"
                checked={ids.includes(r.id)}
                disabled={!ids.includes(r.id) && ids.length >= 500}
                onChange={(e) => select(e.target.checked ? [...ids, r.id] : ids.filter((id) => id !== r.id))}
              />
              {projects.get(r.project_id)?.key} · {r.name} · {calendarDay(r.target_date, locale)}
            </label>
          ))}
          {!available.length && <p className="muted">{t('noLocal')}</p>}
        </div>
      </fieldset>
    </PlanForm>
  )
}

export function RemoveItem({ item, close }: { item: PlanCapacity | PlanRelease; close: () => void }) {
  const t = useText(planText)
  const { locale } = useLocale()
  const c = useText(common)
  const { teams } = usePlan()
  const save = usePatchScenario(close)
  const title =
    'name' in item
      ? item.name
      : [teams.get(item.team_id), calendarPeriod(item.period_start, item.period_end, locale)].join(' · ')
  const submit = () =>
    save.patch(
      'name' in item
        ? { releases: save.initial.releases.filter((r) => r.id !== item.id) }
        : { capacities: save.initial.capacities.filter((row) => row !== item) },
    )
  return (
    <PlanForm
      title={c('delete') + ' · ' + title}
      size="small"
      close={close}
      save={save}
      ready
      submit={submit}
      button={c('delete')}
      danger
    >
      <p>{t('removeHint')}</p>
    </PlanForm>
  )
}
