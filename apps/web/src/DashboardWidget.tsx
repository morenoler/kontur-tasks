import { useQuery } from '@tanstack/react-query'
import {
  Activity as ActivityIcon,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  ChartBar,
  ChartLine,
  ChartPie,
  ChevronRight,
  Database,
  Grid2X2,
  Hash,
  LockKeyhole,
  RefreshCw,
  Settings2,
  Table2,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import type { DashboardWidget as Widget } from '../../../packages/contracts/src/dashboards.js'
import type { Accepted, Job } from '../../../packages/contracts/src/jobs.js'
import type { ReportResponse } from '../../../packages/contracts/src/reports.js'
import { CustomChart } from './AnalyticsChart'
import { SegmentDrawer, SnapshotIssues, useSnapshotExpiry, type ChartSelection } from './AnalyticsIssues'
import { buildWidgetQuery, type Slot } from './analytics-model'
import { analyticsText } from './analytics-text'
import { dashboardText } from './dashboard-text'
import { Loading } from './frame'
import { failure } from './identity'
import { IssueLink } from './issue-context'
import { useLocale, useText } from './locale'
import { formatDate } from './projects'
import { reportText } from './report-text'
import { Problem } from './ui'
import { useSite } from './work-context'

const widgetIcons = {
  ACTIVITY: ActivityIcon,
  TABLE: Table2,
  MATRIX: Grid2X2,
  NUMBER: Hash,
  BAR: ChartBar,
  LINE: ChartLine,
  PIE: ChartPie,
} satisfies Record<Widget['type'], LucideIcon>

function Activity({ data }: { data: ReportResponse }) {
  const t = useText(analyticsText)
  const { locale } = useLocale()
  const rows = data.analysis?.custom?.recent ?? []
  const kinds: Record<string, keyof typeof analyticsText> = {
    'issue.created': 'createdIssue',
    'issue.edited': 'editedIssue',
    'issue.updated': 'editedIssue',
    'issue.transitioned': 'transitionedIssue',
    'issue.assigned': 'assignedIssue',
    'comment.created': 'commentedIssue',
  }
  if (!rows.length) return <p className="small muted">{t('noneFound')}</p>
  return (
    <ol className="dashboard-activity" aria-label={t('activity')}>
      {rows.map((r, i) => (
        <li key={i}>
          <IssueLink issueKey={r.key}>
            <strong>{r.key}</strong> · {r.summary}
          </IssueLink>
          <span>
            {t(Object.hasOwn(kinds, r.kind) ? kinds[r.kind]! : 'changedIssue')} ·{' '}
            <time dateTime={r.at}>{formatDate(r.at, locale, data.timezone, true)}</time>
          </span>
        </li>
      ))}
    </ol>
  )
}

function Content({ widget, data, refresh }: { widget: Widget; data: ReportResponse; refresh: () => void }) {
  const t = useText(analyticsText)
  const dashboard = useText(dashboardText)
  const [selection, choose] = useState<ChartSelection>()
  const expired = useSnapshotExpiry(data.expires_at)
  const { locale } = useLocale()
  const custom = data.analysis?.custom
  if (expired || !custom)
    return (
      <button className="button compact" type="button" onClick={refresh}>
        <RefreshCw size={15} aria-hidden />
        {dashboard('refreshData')}
      </button>
    )
  return (
    <>
      <div
        className="dashboard-widget-body"
        data-shape={widget.type}
        data-overdue={widget.overdue && custom.count > 0}
      >
        {widget.type === 'TABLE' ? (
          <SnapshotIssues data={data} segment="ALL" refresh={refresh} />
        ) : widget.type === 'ACTIVITY' ? (
          <Activity data={data} />
        ) : widget.type === 'NUMBER' || widget.type === 'MATRIX' ? (
          <CustomChart compact type={widget.type} custom={custom} choose={choose} />
        ) : (
          <figure data-picture="" className="dashboard-plot" aria-label={widget.title}>
            <figcaption className={custom.metric === 'COUNT' ? 'sr-only' : 'small muted'}>
              {t(custom.metric)} · {custom.total.toLocaleString(locale)}
            </figcaption>
            <CustomChart compact type={widget.type} custom={custom} choose={choose} />
            {widget.type === 'PIE' &&
              custom.metric === 'COUNT' &&
              !custom.multivalued &&
              custom.count > 0 &&
              custom.count < 10000 &&
              custom.segments.length > 0 && (
                <strong className="dashboard-ring-total" aria-hidden>
                  {custom.count.toLocaleString(locale)}
                </strong>
              )}
          </figure>
        )}
      </div>
      <div className="dashboard-widget-bottom">
        <div className="dashboard-widget-source">
          <Database size={14} aria-hidden />
          <span title={data.source_name}>{data.source_name}</span>
        </div>
        <button
          type="button"
          disabled={!custom.count}
          onClick={() => choose({ segment: 'ALL', label: t('ALL') })}
        >
          {t('count')} · {custom.count.toLocaleString(locale)} <ChevronRight size={14} aria-hidden />
        </button>
      </div>
      {selection && (
        <SegmentDrawer data={data} selection={selection} refresh={refresh} close={() => choose(undefined)} />
      )}
    </>
  )
}

type Tools = { up?: () => void; down?: () => void; edit?: () => void; remove?: () => void }
function Card({
  slot,
  title,
  icon: Icon = LockKeyhole,
  actions,
  children,
}: {
  slot: Slot
  title: string
  icon?: LucideIcon
  actions?: Tools
  children: ReactNode
}) {
  const t = useText(dashboardText)
  const style = { '--cols': slot.width, '--rows': slot.height } as CSSProperties
  return (
    <article
      aria-label={title}
      className={'dashboard-widget' + (actions ? ' editable' : '')}
      data-rows={slot.height}
      style={style}
    >
      <div className="dashboard-widget-top">
        <h2 title={title}>
          <Icon size={17} aria-hidden />
          <span>{title}</span>
        </h2>
        {actions && (
          <div className="dashboard-tools">
            <button
              className="icon-button"
              disabled={!actions.up}
              type="button"
              aria-label={t('up')}
              title={t('up')}
              onClick={actions.up}
            >
              <ArrowUp size={16} aria-hidden />
            </button>
            <button
              className="icon-button"
              disabled={!actions.down}
              type="button"
              aria-label={t('down')}
              title={t('down')}
              onClick={actions.down}
            >
              <ArrowDown size={16} aria-hidden />
            </button>
            {actions.edit && (
              <button
                className="icon-button"
                aria-label={t('editWidget')}
                title={t('editWidget')}
                type="button"
                onClick={actions.edit}
              >
                <Settings2 size={16} aria-hidden />
              </button>
            )}
            {actions.remove && (
              <button
                className="icon-button"
                aria-label={t('removeWidget')}
                title={t('removeWidget')}
                type="button"
                onClick={actions.remove}
              >
                <Trash2 size={16} aria-hidden />
              </button>
            )}
          </div>
        )}
      </div>
      {children}
    </article>
  )
}

type WidgetProps = { slot: Slot; temporary: string; today: string; actions?: Tools }
function Blocked({ slot, actions }: { slot: Slot; actions?: Tools }) {
  const t = useText(dashboardText)
  const label = t('unavailable')
  return (
    <Card slot={slot} title={label} actions={actions ? { up: actions.up, down: actions.down } : undefined}>
      <div className="dashboard-widget-body muted">{useText(analyticsText)('neutral')}</div>
    </Card>
  )
}
function Calculation({
  slot: widget,
  actions,
  temporary,
  today,
}: { slot: Widget } & Omit<WidgetProps, 'slot'>) {
  const { key, session, api } = useSite()
  const t = useText(dashboardText)
  const labels = useText(reportText)
  const [token, reset] = useState(() => crypto.randomUUID())
  const refresh = () => reset(crypto.randomUUID())
  const input = buildWidgetQuery(widget, temporary, session.user.timezone, today)
  const tooLong = (input.filters?.jql?.length ?? 0) > 8192
  const shared = { gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false, staleTime: Infinity }
  const report = useQuery({
    ...shared,
    queryKey: [...key, '/reports/query', 'dashboard', input, token],
    enabled: !tooLong,
    queryFn: ({ signal }) =>
      api.request<ReportResponse | Accepted>('/reports/query', {
        method: 'POST',
        body: input,
        signal,
        idempotencyKey: token,
      }),
  })
  const accepted = report.data && 'job_id' in report.data ? report.data.job_id : undefined
  const path = '/jobs/' + accepted
  const job = useQuery({
    ...shared,
    queryKey: [...key, path],
    enabled: !!accepted,
    queryFn: ({ signal }) => api.request<Job>(path, { signal }),
    refetchInterval: (state) =>
      ['QUEUED', 'RUNNING'].includes(state.state.data?.state ?? '') ? 1500 : false,
  })
  const done = job.data?.state === 'SUCCEEDED'
  const completed = useQuery({
    ...shared,
    queryKey: [...key, path + '/report'],
    enabled: !!accepted && done,
    queryFn: ({ signal }) => api.request<ReportResponse>(path + '/report', { signal }),
  })
  const data = report.data && 'run_id' in report.data ? report.data : completed.data
  const error = report.error || job.error || completed.error
  const terminal = !!job.data && !['QUEUED', 'RUNNING', 'SUCCEEDED'].includes(job.data.state)
  if ((error && [403, 404].includes(failure(error).status ?? 0)) || job.data?.error_code === 'FORBIDDEN')
    return <Blocked slot={widget} actions={actions} />
  return (
    <Card
      title={widget.title}
      slot={widget}
      actions={actions}
      icon={widget.overdue ? CalendarClock : widgetIcons[widget.type]}
    >
      {tooLong ? (
        <p className="field-error" role="alert">
          {t('tooLong')}
        </p>
      ) : error ? (
        <Problem reason={error} retry={refresh} />
      ) : terminal ? (
        <div className="dashboard-widget-body">
          <p role="alert">{labels('interrupted')}</p>
          <button className="button compact" type="button" onClick={refresh}>
            {t('refreshData')}
          </button>
        </div>
      ) : data ? (
        <Content key={data.run_id} data={data} widget={widget} refresh={refresh} />
      ) : (
        <Loading label={t('pending')} />
      )}
    </Card>
  )
}
export function DashboardWidget(props: WidgetProps) {
  if ('restricted' in props.slot) return <Blocked slot={props.slot} actions={props.actions} />
  // A changed source, filter or parameter starts a fresh idempotent calculation.
  return (
    <Calculation
      key={JSON.stringify([props.slot, props.temporary, props.today])}
      {...props}
      slot={props.slot}
    />
  )
}
