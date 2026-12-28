import { Fragment } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { ViewBucket, ViewIssue, ViewItems, ViewLayout } from '../../../packages/contracts/src/views.js'
import { IssueLink } from './issue-context'
import { useText, useLocale } from './locale'
import { useSite } from './work-context'
import { useCatalogLabel } from './project-context'
import { formatDate } from './projects'
import { dayLabel } from './view-dates'
import { viewText } from './view-text'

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
export function ViewOverview({ project, data, select }: Props) {
  const t = useText(viewText),
    label = useCatalogLabel(),
    { locale } = useLocale(),
    { session } = useSite()
  function title(b: ViewBucket) {
    if (b.dimension === 'ASSIGNEE') return b.name || t('missing')
    if (b.dimension === 'CATEGORY') return t(category(b.value))
    if (b.dimension === 'PRIORITY') {
      const priority = project.priorities.find((p) => p.id === b.value)
      return priority ? label(priority) : b.name
    }
    return dayLabel(b.value, locale, { day: 'numeric', month: 'long' })
  }
  const groups = [
    ['byAssignee', 'ASSIGNEE'],
    ['byCategory', 'CATEGORY'],
    ['byPriority', 'PRIORITY'],
    ['soon', 'DUE'],
  ] as const
  return (
    <section className="view-overview">
      <div className="view-metrics">
        {groups.map(([head, key]) => {
          const entries = data.buckets.filter((b) => b.dimension === key)
          if (key === 'DUE') entries.sort((a, b) => a.value.localeCompare(b.value))
          return (
            <section key={key} className="view-metric">
              <h3>
                {t(head)}
                <span>{entries.reduce((n, r) => n + r.count, 0)}</span>
              </h3>
              {!entries.length && <span className="small muted">{t('noIssues')}</span>}
              <div className="metric-rows">
                {entries.map((entry) => (
                  <button
                    key={entry.value}
                    type="button"
                    onClick={() => select({ ...entry, name: title(entry) })}
                    className={'metric-row metric-' + entry.dimension}
                  >
                    <span className="truncate">{title(entry)}</span>
                    <strong>{entry.count}</strong>
                    <ArrowUpRight size={14} aria-hidden />
                    <i aria-hidden>
                      <i style={{ width: (100 * entry.count) / data.total + '%' }} />
                    </i>
                  </button>
                ))}
              </div>
            </section>
          )
        })}
      </div>
      <section className="view-activity">
        <h3>{t('recent')}</h3>
        {!data.events.length && <span className="small muted">{t('noEvents')}</span>}
        {data.events.map((e) => (
          <div key={e.id}>
            <IssueLink issueKey={e.key} className="truncate">
              {e.key} · {e.summary}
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
