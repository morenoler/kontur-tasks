import { Fragment } from 'react'
import { ChevronRight, History, Plus } from 'lucide-react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { ViewBucket, ViewIssue, ViewItems, ViewLayout } from '../../../packages/contracts/src/views.js'
import { IssueLink, useIssues } from './issue-context'
import { issueText } from './issue-text'
import { useText, useLocale } from './locale'
import { useSite } from './work-context'
import { useCatalogLabel } from './project-context'
import { formatDate, hasProjectPermission } from './projects'
import { addDays, dayLabel } from './view-dates'
import { viewText } from './view-text'
import './styles/overview.css'

function category(value: string) {
  return value === 'TODO' || value === 'IN_PROGRESS' || value === 'DONE' ? value : 'NONE'
}
type Group = ViewLayout['group_by']
export function groupName(r: ViewIssue, group: Group) {
  if (group === 'STATUS') return r.status.id
  if (group === 'CATEGORY') return r.status.category
  if (group === 'ASSIGNEE') return r.assignee?.id ?? 'UNASSIGNED'
  if (group === 'PRIORITY') return r.priority.id
  return ''
}
export function useGrouping() {
  const t = useText(viewText),
    label = useCatalogLabel()
  return (r: ViewIssue, group: Group) => {
    if (group === 'STATUS') return label(r.status)
    if (group === 'CATEGORY') return t(category(r.status.category))
    if (group === 'ASSIGNEE') return r.assignee?.name ?? t('missing')
    if (group === 'PRIORITY') return label(r.priority)
    return ''
  }
}
export function ViewTable({ rows, layout }: { rows: ViewIssue[]; layout: ViewLayout }) {
  const t = useText(viewText),
    label = useCatalogLabel(),
    group = useGrouping()
  const { columns, group_by } = layout
  if (!rows.length) return <p className="muted">{t('noIssues')}</p>
  function display(row: ViewIssue, col: (typeof columns)[number]) {
    if (col === 'status')
      return (
        <span
          className={
            'badge ' +
            (row.status.category === 'DONE'
              ? 'positive'
              : row.status.category === 'IN_PROGRESS'
                ? 'blue'
                : '')
          }
        >
          {label(row.status)}
        </span>
      )
    if (col === 'assignee') return row.assignee?.name ?? t('missing')
    if (col === 'priority' || col === 'type') return label(row[col])
    return row[col] ?? '—'
  }
  return (
    <div className="saved-table">
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c}>{t(c)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const prev = rows[index - 1]
            const start =
              group_by !== 'NONE' && (!prev || groupName(row, group_by) !== groupName(prev, group_by))
            return (
              <Fragment key={row.id}>
                {start && (
                  <tr className="view-group">
                    <th colSpan={columns.length}>{group(row, group_by)}</th>
                  </tr>
                )}
                <tr>
                  {columns.map((c, i) => (
                    <td key={c}>
                      {c === 'key' ||
                      c === 'summary' ||
                      (!i && !columns.includes('key') && !columns.includes('summary')) ? (
                        <IssueLink issueKey={row.key}>{display(row, c)}</IssueLink>
                      ) : (
                        display(row, c)
                      )}
                    </td>
                  ))}
                </tr>
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
type Props = { project: ProjectDetail; data: ViewItems; select: (bucket: ViewBucket) => void }

function EmptySummary({ project }: Pick<Props, 'project'>) {
  const { create } = useIssues()
  const t = useText(viewText)
  const task = useText(issueText)
  return (
    <section className="view-overview overview-empty">
      <img src="/folder.svg" alt="" width="118" height="90" />
      <div>
        <h2>{t('noIssues')}</h2>
        <p>{t('summaryHint')}</p>
      </div>
      {create && !project.archived_at && hasProjectPermission(project, 'issue.create') && (
        <button type="button" className="button" onClick={() => create({ projectId: project.id })}>
          <Plus size={16} aria-hidden />{task('newIssue')}
        </button>
      )}
    </section>
  )
}

function Deadlines({ data, select }: Pick<Props, 'data' | 'select'>) {
  const t = useText(viewText)
  const { locale } = useLocale()
  const lang = locale === 'ru' ? 'ru-RU' : 'en-GB'
  const due = data.buckets.filter((entry) => entry.dimension === 'DUE')
  const total = due.reduce((sum, entry) => sum + entry.count, 0)
  const peak = Math.max(1, ...due.map(entry => entry.count))
  const days = Array.from({ length: 7 }, (_, index) => addDays(data.today, index))
  const format = (day: string) => dayLabel(day, lang, { day: 'numeric', month: 'short' })

  return (
    <figure data-picture="" className="overview-deadlines" aria-label={t('soon')}>
      <figcaption>
        <h2>{t('soon')}</h2>
        <strong>{total.toLocaleString(lang)}</strong>
      </figcaption>
      <p>{format(data.today)} – {format(addDays(data.today, 6))}</p>
      {total === 0 ? <div className="week-empty">{t('noDue')}</div> :
        <div className="week-bars">
          {days.map(day => {
            const entry = due.find(item => item.value === day)
            const label = dayLabel(day, lang, { day: 'numeric', month: 'long' })
            const count = entry?.count ?? 0
            const weekday = dayLabel(day, lang, { weekday: 'short' })
            const detail = label + ' · ' + dayLabel(day, lang, { weekday: 'long' }) + ' · ' + count
            const content = <>
              <span className="week-mark" data-peak={count === peak || undefined}>
                <span>{count}</span>
                <i aria-hidden style={{ height: (count / peak) * 100 + '%' }} />
              </span>{' '}
              <time dateTime={day}>
                {weekday} <b>{Number(day.slice(-2))}</b>
              </time>
            </>
            return entry ?
              <button type="button" key={day} title={detail} aria-label={count + ' ' + weekday + ' ' + label}
                onClick={() => select({ ...entry, name: label })} className="metric-DUE">
                {content}
              </button> :
              <span key={day} title={detail}>{content}</span>
          })}
        </div>}
    </figure>
  )
}

function Breakdown({ project, data, select }: Props) {
  const t = useText(viewText)
  const label = useCatalogLabel()
  const { locale } = useLocale()
  const groups = [
    ['byCategory', 'CATEGORY'],
    ['byAssignee', 'ASSIGNEE'],
    ['byPriority', 'PRIORITY'],
  ] as const

  function title(b: ViewBucket) {
    if (b.dimension === 'ASSIGNEE') return b.name || t('missing')
    if (b.dimension === 'CATEGORY') return t(category(b.value))
    const priority = project.priorities.find(p => p.id === b.value)
    return priority ? label(priority) : b.name
  }

  return (
    <figure data-picture="" className="view-metrics" aria-label={t('issueCount')}>
      <figcaption>
        <h2>{t('issueCount')}</h2>
        <strong>{data.total.toLocaleString(locale)}</strong>
      </figcaption>
      <div className="view-distribution">
        {groups.map(([head, key]) => {
          const entries = data.buckets.filter(b => b.dimension === key)
          const largest = entries.reduce((max, entry) => Math.max(max, entry.count), 0)
          return (
            <section key={key} className="view-metric">
              <h3>{t(head)}</h3>
              <div className="metric-rows">
                {entries.map((entry) => {
                  const name = title(entry)
                  return (
                    <button
                      key={entry.value}
                      title={name}
                      type="button"
                      onClick={() => select({ ...entry, name })}
                      className={'metric-row metric-' + entry.dimension}
                      data-peak={entry.count === largest || undefined}
                    >
                      <span className="truncate">{name}</span>
                      <strong>{entry.count}</strong>
                      <ChevronRight size={14} aria-hidden />
                      <i aria-hidden>
                        <i style={{ width: (100 * entry.count) / data.total + '%' }} />
                      </i>
                    </button>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
    </figure>
  )
}

export function ViewOverview({ project, data, select }: Props) {
  const t = useText(viewText)
  const { locale } = useLocale()
  const { session } = useSite()
  if (!data.total) return <EmptySummary project={project} />
  return (
    <section className="view-overview">
      <Breakdown project={project} data={data} select={select} />
      <Deadlines data={data} select={select} />
      <section className="view-activity">
        <h2><History size={17} aria-hidden />{t('recent')}</h2>
        {!data.events.length && <span className="small muted">{t('noEvents')}</span>}
        {data.events.map((e) => (
          <div key={e.id}>
            <IssueLink issueKey={e.key} title={e.summary}>
              <span className="issue-key">{e.key}</span>
              <span className="truncate">{e.summary}</span>
            </IssueLink>
            <span className="small muted">
              {Object.hasOwn(viewText, e.kind) ? t(e.kind as keyof typeof viewText) : e.kind}
            </span>
            <time className="small muted" dateTime={e.occurred_at}>
              {formatDate(e.occurred_at, locale, session.user.timezone, true)}
            </time>
          </div>
        ))}
      </section>
    </section>
  )
}
