import { calendarPeriod } from './display-format'
import { DayStamp, DateSpan } from './DayStamp'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { PlanCapacity, PlanRelease, TeamLoad } from '../../../packages/contracts/src/plans.js'
import { common, useText, useLocale } from './locale'
import { usePlan } from './plan-data'
import { capacityRatio } from './plan-model'
import { planText } from './plan-text'
import { CapacityForm, ReleaseForm, RemoveItem } from './PlanProgramForms'
import { PlanLink } from './PlanShared'
import { Blank } from './ui'
import { useSite } from './work-context'

type Action =
  | { mode: 'capacity'; item?: PlanCapacity }
  | { mode: 'release'; item?: PlanRelease }
  | { mode: 'delete'; item: PlanCapacity | PlanRelease }
function Actions({ title, edit, remove }: { title: string; edit: () => void; remove: () => void }) {
  const c = useText(common)
  return (
    <div className="plan-actions">
      <button type="button" className="icon-button" aria-label={c('edit') + ' · ' + title} onClick={edit}>
        <Pencil size={15} aria-hidden />
      </button>
      <button type="button" className="icon-button" aria-label={c('delete') + ' · ' + title} onClick={remove}>
        <Trash2 size={15} aria-hidden />
      </button>
    </div>
  )
}
export function LoadValue({ load }: { load: TeamLoad }) {
  const { locale } = useLocale()
  const t = useText(planText)
  return (
    <div className={'plan-load' + (load.no_resource || (load.ratio ?? 0) > 1 ? ' over' : '')}>
      <div className="plan-line">
        <span>
          {load.used.toLocaleString(locale)} / {load.capacity.toLocaleString(locale)}{' '}
          {t(load.unit === 'POINTS' ? 'points' : 'seconds')}
        </span>
        <b>{capacityRatio(load.ratio, locale)}</b>
      </div>
      {load.ratio === null ? (
        <small>{t('noResource')}</small>
      ) : (
        <progress aria-label={t('load')} value={Math.min(1, load.ratio)} max={1} />
      )}
      {!!load.unestimated && (
        <small>
          {t('unestimated')} · {load.unestimated}
        </small>
      )}
    </div>
  )
}
const slot = (row: PlanCapacity) => row.period_start + '/' + row.period_end
export function PlanProgram() {
  const { scenario, teams, options, canManage } = usePlan()
  const { path } = useSite()
  const t = useText(planText)
  const [open, edit] = useState<Action | null>(null)
  const close = () => edit(null)
  const names = new Map(options.releases.map((r) => [r.id, r]))
  const sprints = new Map(options.sprints.map((s) => [s.id, s.name]))
  const { locale } = useLocale()
  const periods = new Map(scenario.capacities.map((period) => [slot(period), period]))
  const slots = [...periods.keys()].sort()
  const lookup = new Map(scenario.loads.map((load) => [load.team_id + slot(load), load]))
  const byTeam = new Map(scenario.capacities.map((period) => [period.team_id + slot(period), period]))
  const teamIds = [...new Set(scenario.capacities.map((row) => row.team_id))]
  return (
    <>
      <div className="plan-line">
        <h2>{t('compareLoad')}</h2>
        {options.teams_enabled && (
          <div className="plan-actions">
            <Link to={path('/teams')}>{t('manageTeams')}</Link>
            {canManage && (
              <button type="button" className="button" onClick={() => edit({ mode: 'capacity' })}>
                <Plus size={16} aria-hidden />
                {t('newPeriod')}
              </button>
            )}
          </div>
        )}
      </div>
      {!options.teams_enabled ? (
        <p className="note">{t('noGroups')}</p>
      ) : !slots.length ? (
        <Blank title={t('noPeriods')} hint={t('noPeriodsHint')} />
      ) : (
        <>
          <p className="muted small">{t('periodHint')}</p>
          <div className="plan-scroll" tabIndex={0} role="region" aria-label={t('compareLoad')}>
            <table className="plan-program">
              <thead>
                <tr>
                  <th scope="col">{t('TEAM')}</th>
                  {slots.map((slot) => (
                    <th key={slot} scope="col">
                      <DateSpan start={periods.get(slot)!.period_start} end={periods.get(slot)!.period_end} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {teamIds.map((id) => (
                  <tr key={id}>
                    <th scope="row">{teams.get(id)}</th>
                    {slots.map((key) => {
                      const load = lookup.get(id + key),
                        period = byTeam.get(id + key)
                      if (!period || !load) return <td key={key}>—</td>
                      return (
                        <td key={key}>
                          <div className="plan-line">
                            <span className="muted small">
                              {period.sprint_id ? sprints.get(period.sprint_id) : 'Kanban'}
                            </span>
                            {canManage && (
                              <Actions
                                title={
                                  teams.get(id) +
                                  ' · ' +
                                  calendarPeriod(period.period_start, period.period_end, locale)
                                }
                                edit={() => edit({ mode: 'capacity', item: period })}
                                remove={() => edit({ mode: 'delete', item: period })}
                              />
                            )}
                          </div>
                          <LoadValue load={load} />
                          {!!load.issue_ids.length && (
                            <div className="plan-slots">
                              {load.issue_ids.map((issue) => (
                                <PlanLink key={issue} id={issue} short />
                              ))}
                            </div>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div className="plan-line">
        <h2>{t('releases')}</h2>
        {canManage && (
          <button type="button" className="button" onClick={() => edit({ mode: 'release' })}>
            <Plus size={16} aria-hidden />
            {t('newRelease')}
          </button>
        )}
      </div>
      <p className="muted small">{t('releaseHint')}</p>
      <div className="plan-cards">
        {scenario.releases.map((release) => (
          <article className="plan-card" key={release.id}>
            <header className="plan-line">
              <b>{release.name}</b>
              {canManage && (
                <Actions
                  title={release.name}
                  edit={() => edit({ mode: 'release', item: release })}
                  remove={() => edit({ mode: 'delete', item: release })}
                />
              )}
            </header>
            <span>
              {t('releaseDate')} · <DayStamp day={release.target_date} />
            </span>
            <ul>
              {release.release_ids.map((id) => {
                const local = names.get(id)
                const project = options.projects.find((p) => p.id === local?.project_id)
                return local && project ? (
                  <li key={id}>
                    <Link to={path('/p/' + project.key + '/releases?release_id=' + id)}>
                      {project.key} · {local.name}
                    </Link>{' '}
                    · <DayStamp day={local.target_date} />
                  </li>
                ) : null
              })}
            </ul>
          </article>
        ))}
      </div>
      {open &&
        canManage &&
        (open.mode === 'release' ? (
          <ReleaseForm current={open.item} close={close} />
        ) : open.mode === 'capacity' ? (
          <CapacityForm current={open.item} close={close} />
        ) : (
          <RemoveItem item={open.item} close={close} />
        ))}
    </>
  )
}
