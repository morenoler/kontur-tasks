import { ArrowLeft, ArrowRight, CalendarDays, ChevronRight, Copy, Maximize2, Pencil, Plus, UserRound } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { CustomDetails, FieldText } from './CustomFields'
import type { FieldValue } from '../../../packages/contracts/src/fields.js'
import { LifecycleActions } from './IssueLifecycle'
import { FeatureGate } from './features'
import { ExtensionPanels } from './ExtensionPanels'
import { RepeatAction } from './Recurrence'
import { ManualRules } from './RuleRuns'
import { CloneButton } from './IssueDerivatives'
import { ConvertIssue } from './ConvertIssue'
import { IssueReleases } from './IssueReleases'
import { useHideCachedData } from './query-access'
import { IssueTags } from './IssueTags'
import { Worklogs } from './Worklogs'
import { Attachments } from './Attachments'
import { IssueParticipation } from './IssueParticipation'
import type { HistoryEntry, IssueDetail, Person, ProjectDetail } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { discussionText } from './discussion-text'
import Discussion from './Discussion'
import ApprovalPanel from './ApprovalPanel'
import { LinkedIssues, LinkHistory } from './LinkedIssues'
import { IssueLink, useIssue, useIssues } from './issue-context'
import { isEpic, isSubtask, issueRoute, secondsText } from './issue-model'
import { issueText } from './issue-text'
import { Due, FlagMark, MoveButton, Priority, TypeIcon } from './IssueParts'
import { common, useLocale, useText, useTitle } from './locale'
import { Markdown } from './Markdown'
import { Favorite, useCatalogLabel, useProject } from './project-context'
import { projectText } from './project-text'
import { formatDate, projectRoute } from './projects'
import { Avatar, Dialog, More, Problem } from './ui'
import { usePages, useSite } from './work-context'

function PersonName({ person }: { person: Person | null }) {
  const t = useText(issueText)
  return person ? <span className="person">
    <Avatar name={person.name} id={person.id} size="tiny" />{person.name}
  </span> : <span className="person muted"><UserRound size={16} aria-hidden />{t('unassigned')}</span>
}

function Details({ issue, project }: { issue: IssueDetail; project?: ProjectDetail }) {
  const t = useText(issueText)
  const { locale } = useLocale()
  const label = useCatalogLabel()
  const { session } = useSite()
  const date = (value: string) => formatDate(value, locale, session.user.timezone, true)
  return <aside className="issue-facts">
    <h3>{t('details')}</h3>
    <dl>
      <dt>{t('assignee_id')}</dt><dd><PersonName person={issue.assignee} /></dd>
      <dt>{t('reporter_id')}</dt><dd><PersonName person={issue.reporter} /></dd>
      {issue.creator.id !== issue.reporter_id && <><dt>{t('creator')}</dt><dd><PersonName person={issue.creator} /></dd></>}
      <dt>{t('priority_id')}</dt><dd><Priority priority={issue.priority} /></dd>
      {issue.security_level && <><dt>{t('security_level_id')}</dt><dd>{issue.security_level.name}</dd></>}
      <dt>{t('start_date')}</dt><dd><Due icon={CalendarDays} value={issue.start_date} done /></dd>
      <dt>{t('due_date')}</dt><dd><Due icon={CalendarDays} value={issue.due_date} done={issue.status.category === 'DONE'} /></dd>
      {issue.resolution && <><dt>{t('resolution_id')}</dt><dd>{label(issue.resolution)}</dd></>}
      {issue.points != null && <><dt>{t('points')}</dt><dd>{issue.points.toLocaleString(locale)}</dd></>}
      {issue.original_seconds != null && <><dt>{t('original_seconds')}</dt><dd>{secondsText(issue.original_seconds, locale)}</dd></>}
      {issue.spent_seconds > 0 && <><dt>{t('spent_seconds')}</dt><dd>{secondsText(issue.spent_seconds, locale)}</dd></>}
      {issue.remaining_seconds != null && <><dt>{t('remaining_seconds')}</dt><dd>{secondsText(issue.remaining_seconds, locale)}</dd></>}
      <CustomDetails project={project} fields={issue.custom_fields} />
    </dl>
    <dl className="issue-dates">
      <dt>{t('created_at')}</dt><dd>{date(issue.created_at)}</dd>
      <dt>{t('updated_at')}</dt><dd>{date(issue.updated_at)}</dd>
      {issue.resolved_at && <><dt>{t('resolved_at')}</dt><dd>{date(issue.resolved_at)}</dd></>}
    </dl>
  </aside>
}

function HistoryValue({ value, field, project, issue }: {
  value: unknown; field: string; project?: ProjectDetail; issue: IssueDetail
}) {
  const task = useText(issueText)
  const { session } = useSite()
  const t = useText(common)
  const label = useCatalogLabel()
  const { locale } = useLocale()
  if (value == null || value === '') return <>—</>
  const custom = issue.custom_fields.find(f => 'cf['+f.id+']' === field)
  if (custom) return <FieldText field={custom} project={project} value={value as FieldValue} />
  if ((field === 'labels' || field === 'components') && Array.isArray(value)) return <>{value.join(', ') || '—'}</>
  if (field === 'link') return <LinkHistory value={value} />
  if (typeof value === 'boolean') return <>{t(value ? 'yes' : 'no')}</>
  if (typeof value === 'number') return <>{field.endsWith('_seconds') ? secondsText(value, locale) : value.toLocaleString(locale)}</>
  if (typeof value === 'string' && (field === 'start_date' || field === 'due_date')) return <Due value={value} done />
  if (typeof value === 'string' && field.endsWith('_at') && Number.isFinite(Date.parse(value))) {
    return <>{formatDate(value, locale, session.user.timezone, true)}</>
  }
  if (field === 'parent_id' && issue.parent?.id === value) return <>{issue.parent.key}</>
  if (field === 'creator_id' && issue.creator.id === value) return <>{issue.creator.name}</>
  if (field === 'workflow_version_id' && typeof value === 'string') return <span title={value}>{value.slice(0, 8)}</span>
  if (project && typeof value === 'string' && field.endsWith('_id')) {
    if (project.id === value) return <>{project.name}</>
    const member = project.members.find(({ id }) => id === value)
    if (member) return <>{member.name}</>
    const entry = [...project.priorities, ...project.statuses, ...project.types, ...project.resolutions]
      .find(({ id, code }) => id === value || code === value)
    if (entry) return <>{label(entry)}</>
  }
  if (field.endsWith('_id')) return <>{task('inaccessible')}</>
  return <>{typeof value === 'object' ? JSON.stringify(value) : String(value)}</>
}

function History({ issue, project }: { issue: IssueDetail; project?: ProjectDetail }) {
  const t = useText(issueText)
  const { session } = useSite()
  const { locale } = useLocale()
  const history = usePages<HistoryEntry>('/issues/' + issue.id + '/history')
  if (history.isPending) return <Loading />
  if (history.isError) return <Problem reason={history.error} retry={() => void history.refetch()} />
  if (!history.items.length) return <p className="muted small">{t('noHistory')}</p>
  return <div className="history-feed">
    {history.items.map((entry) => {
      const action = entry.action.toUpperCase()
      const key = action === 'ISSUE.CONVERTED' ? 'convertedAction' : action === 'ISSUE.WORKLOGGED' ? 'workedAction' : action.includes('COMMENT') ? 'commentAction' : action.includes('CREAT') ? 'createdAction'
        : /TRANSITION|STATUS/.test(action) ? 'movedAction' : 'changedAction'
      return <article className="history-row" key={entry.id}>
        <Avatar name={entry.actor.name} id={entry.actor.id} size="small" />
        <div>
          <div className="history-heading"><strong>{entry.actor.name}</strong> {t(key)}
            <time dateTime={entry.occurred_at}>{formatDate(entry.occurred_at, locale, session.user.timezone, true)}</time>
          </div>
          {Object.entries(entry.changes).map(([field, value]) => <div key={field} className="history-change">
            <span>{field === 'link' ? t('linkChange') : Object.hasOwn(issueText, field) ? t(field as keyof typeof issueText) : issue.custom_fields.find(f => 'cf['+f.id+']' === field)?.name ?? field}</span>
            <span className="history-value"><HistoryValue value={value.from} field={field} project={project} issue={issue} /></span>
            <ArrowRight size={14} aria-hidden />
            <span className="history-value"><HistoryValue value={value.to} field={field} project={project} issue={issue} /></span>
          </div>)}
        </div>
      </article>
    })}
    <More list={history} />
  </div>
}

function RelatedIssues({ issue }: { issue: IssueDetail }) {
  const t = useText(issueText)
  const { create } = useIssues()
  if (isSubtask(issue.type)) return null
  const epic = isEpic(issue.type)
  return <section className="related-issues">
    <header>
      <h3>{t(epic ? 'children' : 'subtasks')} <span className="badge">{issue.children.length}</span></h3>
      {create && issue.permissions.includes('issue.create') && <button className="button plain compact" type="button"
        onClick={() => create({ projectId: issue.project_id, parent: issue })}>
        <Plus size={15} aria-hidden />{t(epic ? 'newChild' : 'newSubtask')}
      </button>}
    </header>
    {!issue.children.length && <p className="muted small">{t('noChildren')}</p>}
    {issue.children.map((child) => <IssueLink key={child.id} issueKey={child.key} className="related-link">
      <span className="issue-key">{child.key}</span><span>{child.summary}</span><ChevronRight size={15} aria-hidden />
    </IssueLink>)}
  </section>
}

function Activity({ issue, project }: { issue: IssueDetail; project?: ProjectDetail }) {
  const t = useText(discussionText)
  const [tab, setTab] = useState<'comments' | 'history' | 'worklogs'>('comments')
  return <section className="issue-activity">
    <div className="view-tabs">
      {(['comments', 'history', 'worklogs'] as const).map(item =>
        <button type="button" key={item} className={'view-tab' + (tab === item ? ' active' : '')}
          aria-pressed={tab === item} onClick={() => setTab(item)}>{t(item)}</button>)}
    </div>
    {tab === 'history' ? <History issue={issue} project={project} />
      : tab === 'worklogs' ? <Worklogs issue={issue} /> : <Discussion issue={issue} project={project} />}
  </section>
}

import { canReadTeam } from './organization'
const IssueAssets = lazy(() => import('./IssueAssets'))
const IssueProviders = lazy(() => import('./IssueProviders'))

function IssueBody({ issue }: { issue: IssueDetail }) {
  const t = useText(issueText)
  const { edit } = useIssues()
  const { path, tenant } = useSite()
  const label = useCatalogLabel()
  const project = useProject(issue.project_id)
  const editable = issue.permissions.includes('issue.edit')
  return <>
    <div className="issue-subhead">
      {project.data && <Link to={path(projectRoute(project.data))}>{project.data.name}</Link>}
      {project.data && <ChevronRight size={14} aria-hidden />}
      {issue.parent && <>
        <IssueLink issueKey={issue.parent.key} className="truncate" title={issue.parent.summary}>
          {issue.parent.key} · {issue.parent.summary}
        </IssueLink><ChevronRight size={14} aria-hidden />
      </>}
      <span>{label(issue.type)}</span>
      {editable && project.data && <ConvertIssue key={'type-'+issue.id} issue={issue} project={project.data} />}
    </div>
    <h1 className="issue-title">{issue.summary}</h1>
    <div className="issue-actions">
      <MoveButton issue={issue} allowed={issue.permissions.includes('issue.transition')} />
      {editable && <button type="button" className="button compact" onClick={() => edit(issue)}>
        <Pencil size={15} aria-hidden />{t('editIssue')}
      </button>}
      {issue.flagged && <FlagMark text />}
      <div className="issue-participation"><IssueParticipation key={issue.id} issue={issue} /></div>
      {project.data && <div className="issue-lifecycle">
        <LifecycleActions issue={issue} project={project.data} key={'lifecycle-'+issue.id} />
      </div>}
    </div>
    <h2 className="sr-only">{t('contents')}</h2>
    <div className="issue-layout issue-main">
      <section className="issue-description">
        <h3>{t('description')}</h3>
        {issue.description ? <Markdown>{issue.description}</Markdown> : <p className="muted small">{t('noDescription')}</p>}
        <IssueTags issue={issue} />
      </section>
      <div className="issue-inspector">
        <Details issue={issue} project={project.data} />
        <IssueReleases key={'releases-'+issue.id} issue={issue} />
        <div className="issue-tools">
          <CloneButton key={'clone-'+issue.id} issue={issue} />
          {project.data && !issue.archived_at && !project.data.archived_at && <FeatureGate module="AUTOMATION">
            <RepeatAction key={'repeat-'+issue.id} issue={issue} canChange={editable && project.data.permissions.includes('issue.create')} />
            {project.data.permissions.includes('automation.manage') && <ManualRules key={'rules-'+issue.id} projectId={project.data.id} issue={issue} />}
          </FeatureGate>}
        </div>
      </div>
      <div className="issue-content">
        <FeatureGate module="FILES"><Attachments issue={issue} key={'files-'+issue.id} /></FeatureGate>
        <ApprovalPanel issue={issue} key={'approvals-' + issue.id} />
        <RelatedIssues issue={issue} />
        <LinkedIssues issue={issue} key={'links-' + issue.id} />
        {project.data && !project.data.archived_at && canReadTeam(tenant.role) && <FeatureGate module="ASSETS">
          <Suspense fallback={null}><IssueAssets issue={issue} key={'assets-'+issue.id}/></Suspense>
        </FeatureGate>}
        <FeatureGate module="INTEGRATIONS">
          <Suspense fallback={null}><IssueProviders issue={issue} key={'providers-'+issue.id}/></Suspense>
          <ExtensionPanels key={'extensions-'+issue.id} issueId={issue.id} />
        </FeatureGate>
        <Activity key={issue.id} issue={issue} project={project.data} />
      </div>
    </div>
  </>
}

function CopyLink({ issueKey }: { issueKey: string }) {
  const { path, notify } = useSite()
  const t = useText(issueText)
  const [manual, setManual] = useState(false)
  const url = new URL(path(issueRoute(issueKey)), window.location.origin).href
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      notify(t('copied'))
    } catch { setManual(true) }
  }
  return <>
    <button type="button" className="icon-button" aria-label={t('copy')} title={t('copy')} onClick={() => void copy()}>
      <Copy size={16} aria-hidden />
    </button>
    {manual && <Dialog title={t('copy')} onClose={() => setManual(false)}>
      <input data-focus className="control" readOnly aria-label={t('copy')} value={url} onFocus={(event) => event.target.select()} />
    </Dialog>}
  </>
}

export default function IssueCard({ overlay = false }: { overlay?: boolean }) {
  const { issueKey = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const { path } = useSite()
  const t = useText(issueText)
  const detail = useIssue(issueKey)
  const projects = useText(projectText)
  const issue = useHideCachedData(detail) ? null : detail.data
  useTitle(issue ? issue.key + ' · ' + issue.summary : t('issue'))
  if (issue && issue.key !== issueKey) {
    return <Navigate to={path(issueRoute(issue.key))} state={location.state} replace />
  }
  const header = <span className="issue-toolbar">
    {!overlay && <Link className="icon-button" to={path('/home')} title={t('back')} aria-label={t('back')}>
      <ArrowLeft size={17} aria-hidden />
    </Link>}
    {issue && <><TypeIcon type={issue.type} />
      <span className="issue-key">{issue.key}</span>
      {issue.archived_at ? <span className="badge">{projects('readOnly')}</span> : <Favorite item={issue} kind="issue" />}
      <CopyLink issueKey={issue.key} />
      {overlay && <Link className="icon-button" to={path(issueRoute(issue.key))} replace
        title={t('fullScreen')} aria-label={t('fullScreen')}>
        <Maximize2 size={16} aria-hidden />
      </Link>}
    </>}
  </span>
  const body = <>
    {detail.isPending && <Loading />}
    {detail.isError && <Problem reason={detail.error} retry={() => void detail.refetch()} />}
    {issue && <IssueBody key={issue.id} issue={issue} />}
  </>
  return overlay ? (
    <Dialog size="drawer" className="issue-drawer" title={header} onClose={() => navigate(-1)}>
      {body}
    </Dialog>
  ) : (
    <article className="page issue-page">
      {header}{body}
    </article>
  )
}
