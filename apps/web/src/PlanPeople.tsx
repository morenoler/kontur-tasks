import { DayStamp } from './DayStamp'
import { Download, FileUp, Pencil } from 'lucide-react'
import { useState } from 'react'
import { useText, useLocale } from './locale'
import { usePlan } from './plan-data'
import { allocationCsv, capacityRatio } from './plan-model'
import { planText } from './plan-text'
import { PlanAmount, PlanLink } from './PlanShared'
import { AssignmentDialog } from './PlanAssignments'
import { Blank } from './ui'

function download(text: string) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = 'allocations.csv'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
export function PlanPeople() {
  const t = useText(planText)
  const { locale } = useLocale()
  const { scenario, users, canManage } = usePlan()
  const [work, group] = useState(false)
  const [open, edit] = useState<'manual' | 'csv' | null>(null)
  const [limit, more] = useState(100)
  const rows = work ? scenario.work : scenario.people
  const total = rows.reduce((sum, row) => sum + row.seconds, 0)
  const ordered = rows.slice().sort((a, b) => a.week_start.localeCompare(b.week_start))
  return (
    <>
      <div className="plan-line">
        <div className="plan-actions">
          <button className="button" type="button" aria-pressed={!work} onClick={() => group(false)}>
            {t('byPerson')}
          </button>
          <button className="button" type="button" aria-pressed={work} onClick={() => group(true)}>
            {t('byWork')}
          </button>
        </div>
        <div className="plan-actions">
          <button
            className="button"
            type="button"
            onClick={() => download(allocationCsv(scenario.allocations))}
          >
            <Download size={15} aria-hidden />
            {t('downloadCsv')}
          </button>
          {canManage && (
            <>
              <button className="button" type="button" onClick={() => edit('csv')}>
                <FileUp size={15} aria-hidden />
                {t('import')}
              </button>
              <button className="button primary" type="button" onClick={() => edit('manual')}>
                <Pencil size={15} aria-hidden />
                {t('assignments')}
              </button>
            </>
          )}
        </div>
      </div>
      <p className="muted small">{t('workHint')}</p>
      {rows.length ? (
        <div className="plan-scroll plan-people" tabIndex={0} role="region" aria-label={t('people')}>
          <table>
            <thead>
              <tr>
                <th scope="col">{t(work ? 'assignment' : 'person')}</th>
                <th scope="col">{t('monday')}</th>
                <th scope="col">{t('quantity')}</th>
                <th scope="col">{t(work ? 'level0' : 'load')}</th>
              </tr>
            </thead>
            <tbody>
              {ordered.slice(0, limit).map((row, i) => (
                <tr key={i} className={'overload' in row && row.overload ? 'plan-over' : ''}>
                  <th scope="row">{'user_id' in row ? (users.get(row.user_id) ?? '—') : t(row.kind)}</th>
                  <td>
                    <DayStamp day={row.week_start} />
                  </td>
                  <td>
                    <PlanAmount seconds={row.seconds} />
                  </td>
                  <td>
                    {'ratio' in row ? (
                      <>
                        <b>{capacityRatio(row.ratio, locale)}</b>
                        {row.overload && <small>{t('PERSON_OVERLOAD')}</small>}
                      </>
                    ) : row.issue_id ? (
                      <PlanLink id={row.issue_id} />
                    ) : (
                      <>—</>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={2}>
                  {t('total')}
                </th>
                <td colSpan={2}>
                  <b>
                    <PlanAmount seconds={total} />
                  </b>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <Blank title={t('noAssignments')} />
      )}
      {ordered.length > limit && (
        <button className="button" type="button" onClick={() => more(limit + 100)}>
          {t('show')}
        </button>
      )}
      {open && canManage && <AssignmentDialog close={() => edit(null)} csv={open === 'csv'} />}
    </>
  )
}
