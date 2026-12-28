import { axisDay, calendarDay, calendarPeriod } from './display-format'
import { DayStamp } from './DayStamp'
import { CircleAlert, Pencil, Plus, Settings2 } from 'lucide-react'
import { Fragment, useState, useMemo } from 'react'
import type { PlanIssue, Scenario } from '../../../packages/contracts/src/plans.js'
import { common, useText, useLocale } from './locale'
import { usePlan } from './plan-data'
import { planText } from './plan-text'
import { columnOrder, hierarchyFor, planScale, planSpan, type Column, type Parent } from './plan-model'
import { InitiativeForm } from './PlanForms'
import { RowEditor, ViewEditor, levelLabel } from './PlanRowEditor'
import { Dates, NamedIssue, PlanLink, Proposal } from './PlanShared'
import { Blank } from './ui'

type Edge = Scenario['dependencies'][number]
type Scale = ReturnType<typeof planScale>
function Relations({ edges }: { edges: Edge[] }) {
  const t = useText(planText)
  const { edgeDates, issues } = usePlan()
  return (
    <div className="plan-relations">
      {edges.map((edge) => {
        const from = edgeDates.get(edge.source_id)
        const to = edgeDates.get(edge.target_id)
        return (
          <div key={edge.source_id + edge.target_id} className={'plan-edge ' + edge.state}>
            <span>
              <PlanLink id={edge.source_id} short /> · <DayStamp day={from?.due_date} />
            </span>
            <span title={t('edge')}>→</span>
            <span>
              <PlanLink id={edge.target_id} short /> · <DayStamp day={to?.start_date} />
            </span>
            {edge.state !== 'OK' && (
              <small>{t(edge.state === 'VIOLATION' ? 'critical' : 'INCOMPLETE')}</small>
            )}
            {(!issues.has(edge.source_id) || !issues.has(edge.target_id)) && <small>{t('external')}</small>}
          </div>
        )
      })}
    </div>
  )
}
function Bar({ item, scale, conflict }: { item: PlanIssue; scale: Scale; conflict: boolean }) {
  const t = useText(planText)
  const { locale } = useLocale()
  const span = planSpan(scale, item.start_date, item.due_date)
  const previous = planSpan(scale, item.current_values.start_date, item.current_values.due_date)
  const changed =
    item.current_values.start_date !== item.start_date || item.current_values.due_date !== item.due_date
  return (
    <div className="plan-track" style={{ backgroundSize: 100 / scale.marks.length + '% 100%' }}>
      {previous && changed && (
        <span
          className="plan-original"
          style={{ left: previous.offset + '%', width: previous.width + '%' }}
          title={
            t('current') +
            ' · ' +
            calendarPeriod(item.current_values.start_date, item.current_values.due_date, locale)
          }
        />
      )}
      {span ? (
        <span
          className={
            'plan-proposed' +
            (conflict ? ' conflict' : item.done ? ' complete' : item.level === 1 ? ' epic' : '')
          }
          style={{ left: span.offset + '%', width: span.width + '%' }}
          title={item.key + ' · ' + calendarPeriod(item.start_date, item.due_date, locale)}
        >
          {span.width * 5.1 > item.key.length * 8.6 + 10 ? item.key : null}
        </span>
      ) : (
        <small className="muted">{item.start_date && item.due_date ? t('offscreen') : t('noDates')}</small>
      )}
    </div>
  )
}
function PlanCell({ column, item, edges }: { column: Column; item: PlanIssue; edges: Edge[] }) {
  const t = useText(planText)
  const { teams } = usePlan()
  const { locale } = useLocale()
  switch (column) {
    case 'KEY':
      return <NamedIssue value={item} short />
    case 'SUMMARY':
      return item.summary
    case 'TEAM':
      return item.team_id ? (teams.get(item.team_id) ?? '—') : t('unassigned')
    case 'DATES':
      return <Dates value={item} />
    case 'STATUS':
      return t(item.done ? 'done' : 'open')
    case 'PRIORITY':
      return ['CRITICAL', 'HIGH', 'NORMAL', 'LOW'].includes(item.priority)
        ? t(item.priority as keyof typeof planText)
        : item.priority
    case 'ESTIMATE':
      return (
        [
          item.points == null ? '' : item.points.toLocaleString(locale) + ' ' + t('points'),
          item.seconds == null ? '' : item.seconds.toLocaleString(locale) + ' ' + t('seconds'),
        ]
          .filter(Boolean)
          .join(' · ') || '—'
      )
    case 'DEPENDENCIES':
      return edges.length ? <Relations edges={edges} /> : <>—</>
  }
}
function PlanRow({
  item,
  parents,
  columns,
  scale,
  edges,
  edit,
}: {
  item: PlanIssue
  parents: Parent[]
  columns: Column[]
  scale: Scale
  edges: Edge[]
  edit: () => void
}) {
  const t = useText(planText)
  const c = useText(common)
  const { canManage } = usePlan()
  const conflict = edges.some((e) => e.state === 'VIOLATION')
  return (
    <tr className={!item.included ? 'is-excluded' : undefined}>
      <th scope="row">
        <div className="plan-line">
          <small className="muted">{t(levelLabel(item.level))}</small>
          {canManage && (
            <button
              type="button"
              className="icon-button"
              aria-label={c('edit') + ' · ' + item.key}
              onClick={edit}
            >
              <Pencil size={15} aria-hidden />
            </button>
          )}
        </div>
        {!!parents.length && (
          <div className="plan-parents">
            {parents.map((parent) => (
              <Fragment key={parent.id}>
                {parent.key ? <PlanLink id={parent.id} /> : parent.title} ›{' '}
              </Fragment>
            ))}
          </div>
        )}
        {!columns.includes('KEY') && <NamedIssue value={item} short />}
        <PlanCell column={columns[0]!} item={item} edges={edges} />
        {!item.included && <span className="plan-flag">{t('excluded')}</span>}
        {conflict && <span className="plan-flag">{t('critical')}</span>}
        {item.stale && (
          <details className="plan-stale">
            <summary>{t('STALE')}</summary>
            <small>
              {t('snapshot')} · {item.base_version}
            </small>
            <Proposal value={item.base_values} />
            <small>
              {t('current')} · {item.version}
            </small>
            <Proposal value={item.current_values} />
          </details>
        )}
      </th>
      <td>
        <Bar item={item} scale={scale} conflict={conflict} />
        {!columns.includes('DATES') && (
          <small className="muted">
            <Dates value={item} />
          </small>
        )}
      </td>
      {columns.slice(1).map((column) => (
        <td key={column} className={'plan-col-' + column}>
          <PlanCell column={column} item={item} edges={edges} />
        </td>
      ))}
    </tr>
  )
}

export function PlanTimeline() {
  const { scenario, teams, options, canManage } = usePlan()
  const { view } = scenario
  const t = useText(planText)
  const { locale } = useLocale()
  const [open, edit] = useState<'settings' | 'initiative' | PlanIssue | null>(null)
  const [filter, search] = useState('')
  const [limit, more] = useState(75)
  const close = () => edit(null)
  const scale = useMemo(() => planScale(view.start_date, view.end_date), [view])
  const term = filter.trim().toLowerCase()
  const group = options.teams_enabled && view.group_by_team
  const columns = columnOrder(view.columns, options.teams_enabled)
  if (!columns.length) columns.push('KEY')
  const { rows, edges } = useMemo(() => {
    const chain = hierarchyFor(scenario)
    const collator = new Intl.Collator(locale, { numeric: true })
    const title = (item: PlanIssue) => (group && item.team_id ? (teams.get(item.team_id) ?? '') : '')
    const rows = scenario.issues
      .filter((item) => view.levels.includes(item.level))
      .map((item) => {
        const parents = chain(item.issue_id).filter((p) => view.levels.includes(p.level))
        return {
          item,
          parents,
          team: title(item),
          order: parents.map((p) => p.title).join('/') + '/' + item.key,
        }
      })
      .filter(
        (row) => !term || [row.item.summary, row.order, row.team].join(' ').toLowerCase().includes(term),
      )
    rows.sort((a, b) => collator.compare(a.team, b.team) || collator.compare(a.order, b.order))
    const edges = new Map<string, Edge[]>()
    for (const edge of scenario.dependencies) {
      for (const id of [edge.source_id, edge.target_id]) {
        const items = edges.get(id) ?? []
        items.push(edge)
        edges.set(id, items)
      }
    }
    return { rows, edges }
  }, [scenario, group, locale, teams, term, view])
  const initiatives = view.levels.includes(2)
    ? scenario.initiatives.filter((item) => item.name.toLowerCase().includes(term))
    : []
  return (
    <>
      <div className="plan-line">
        <input
          type="search"
          className="control plan-search"
          value={filter}
          onChange={(e) => {
            search(e.target.value)
            more(75)
          }}
          placeholder={t('search')}
          aria-label={t('search')}
        />
        {canManage && (
          <div className="plan-actions">
            <button className="button" type="button" onClick={() => edit('initiative')}>
              <Plus aria-hidden size={16} />
              {t('newInitiative')}
            </button>
            <button className="button" type="button" onClick={() => edit('settings')}>
              <Settings2 aria-hidden size={16} />
              {t('settings')}
            </button>
          </div>
        )}
      </div>
      <div className="plan-timeline">
        {!!initiatives.length && (
          <div className="plan-initiatives">
            {initiatives.map((item) => (
              <span key={item.id}>
                {t('level2')} · {item.name}
              </span>
            ))}
          </div>
        )}
        {!!rows.length && (
          <div className="plan-scroll" tabIndex={0} role="region" aria-label={t('timeline')}>
            <table>
              <thead>
                <tr>
                  <th scope="col">
                    {t(columns[0]!)} · {rows.length}
                  </th>
                  <th scope="col">
                    <div className="plan-scale">
                      {scale.marks.map((mark) => (
                        <time
                          key={mark}
                          dateTime={mark}
                          aria-label={calendarDay(mark, locale)}
                          title={calendarDay(mark, locale)}
                        >
                          {axisDay(mark, locale)}
                        </time>
                      ))}
                    </div>
                  </th>
                  {columns.slice(1).map((c) => (
                    <th key={c} scope="col">
                      {t(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, limit).map(({ item, parents, team }, i) => (
                  <Fragment key={item.issue_id}>
                    {group && (i === 0 || rows[i - 1]?.item.team_id !== item.team_id) && (
                      <tr className="plan-group">
                        <th colSpan={columns.length + 1}>{team || t('unassigned')}</th>
                      </tr>
                    )}
                    <PlanRow
                      item={item}
                      parents={parents}
                      columns={columns}
                      scale={scale}
                      edges={edges.get(item.issue_id) ?? []}
                      edit={() => edit(item)}
                    />
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!rows.length && !initiatives.length && <Blank title={t('noIssues')} hint={t('noIssuesHint')} />}
        {rows.length > limit && (
          <button type="button" className="button" onClick={() => more(limit + 75)}>
            {t('show')}
          </button>
        )}
      </div>
      {!!scenario.dependencies.length && !columns.includes('DEPENDENCIES') && (
        <details className="plan-section">
          <summary>
            <CircleAlert aria-hidden size={15} />
            {t('DEPENDENCIES')} · {scenario.dependencies.length}
          </summary>
          <Relations edges={scenario.dependencies} />
        </details>
      )}
      {canManage &&
        open &&
        (open === 'settings' ? (
          <ViewEditor close={close} />
        ) : open === 'initiative' ? (
          <InitiativeForm close={close} />
        ) : (
          <RowEditor item={open} close={close} />
        ))}
    </>
  )
}
