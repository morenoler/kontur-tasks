import { FileText, ChartNoAxesCombined, Archive, ArrowLeft, CheckCircle2, Package, Plus } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useState, lazy, Suspense } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type {
  Release,
  ReleaseDetail,
  ReleaseIssue,
  ReleaseReadiness,
} from '../../../packages/contracts/src/releases.js'
import { FeatureGate } from './features'
import { Loading } from './frame'
import { IssueLink } from './issue-context'
import { useLocale, useText } from './locale'
import { hasProjectPermission } from './projects'
import { ReleaseForms, type Editor } from './ReleaseForms'
import { releaseText } from './release-text'
import { Blank, More, Problem } from './ui'
import { useInvalidate, usePages, useSite } from './work-context'
import './styles/releases.css'
import { deliveryText } from './delivery-text'
const Notes = lazy(() => import('./ReleaseNotes'))
const Metrics = lazy(() => import('./DeliveryMetrics'))

function State({ release: r }: { release: Release }) {
  const t = useText(releaseText)
  return (
    <span className={'release-state state-' + r.state}>
      {r.state === 'RELEASED' ? <CheckCircle2 size={14} /> : <Package size={14} />}
      {t(r.state)}
    </span>
  )
}

function Progress({ review }: { review: ReleaseReadiness }) {
  const t = useText(releaseText)
  const { locale } = useLocale()
  const { counts, progress } = review
  const total = counts.TODO + counts.IN_PROGRESS + counts.DONE
  const order = ['DONE', 'IN_PROGRESS', 'TODO'] as const
  return (
    <div className="release-progress">
      <div>
        <strong>{t('readiness')}</strong>
        <b>
          {progress === null
            ? '—'
            : progress.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })}
        </b>
      </div>
      <div className="release-bar" aria-hidden>
        {order.map((k) => (
          <span
            key={k}
            className={'release-' + k}
            style={{ width: total ? (counts[k] / total) * 100 + '%' : 0 }}
          />
        ))}
      </div>
      <div className="release-legend">
        {order.map((k) => (
          <span key={k}>
            <i className={'release-' + k} />
            {t(k)} · {counts[k]}
          </span>
        ))}
      </div>
    </div>
  )
}

function Items({ issues }: { issues: ReleaseIssue[] }) {
  const t = useText(releaseText)
  if (!issues.length) return <p className="muted small">{t('none')}</p>
  return (
    <div className="release-items">
      {issues.map((i) => (
        <IssueLink issueKey={i.key} key={i.id}>
          <strong>{i.key}</strong>
          <span>{i.summary}</span>
          <small>{t(i.category)}</small>
        </IssueLink>
      ))}
    </div>
  )
}
function Sheet({
  id,
  manage,
  edit,
  back,
  go,
}: {
  id: string
  manage: boolean
  edit: (state: Editor) => void
  back: () => void
  go: (id: string) => void
}) {
  const t = useText(releaseText)
  const { locale } = useLocale()
  const { session, key, api } = useSite()
  const td = useText(deliveryText),
    [notes, openNotes] = useState(false)
  const url = '/releases/' + id
  const [tab, select] = useState<'FIX' | 'AFFECTS' | 'snapshot'>('FIX')
  const list = usePages<ReleaseIssue>(url + '?kind=' + (tab === 'AFFECTS' ? 'AFFECTS' : 'FIX'))
  const info = list.data?.pages[0] as ReleaseDetail | undefined
  const ready = useQuery({
    queryKey: [...key, url + '/readiness'],
    enabled: !!info && !info.release.merged_into_id,
    queryFn: ({ signal }) => api.request<ReleaseReadiness>(url + '/readiness', { signal }),
  })
  const review = ready.data
  if (list.isError) return <Problem reason={list.error} retry={() => void list.refetch()} />
  // Avoid moving the tabs under the pointer as the progress summary arrives.
  if (!info || (!info.release.merged_into_id && ready.isPending)) return <Loading />
  const r = info.release
  const action = (action: Exclude<Editor['action'], 'create'>) => (
    <button
      type="button"
      className={'button compact' + (action === 'publish' ? ' primary' : '')}
      onClick={() => edit({ action, release: r })}
    >
      {t(action)}
    </button>
  )
  const planned = r.state === 'PLANNED'
  const snapshot = info.snapshot
  const when = (stamp: string) =>
    new Date(stamp).toLocaleString(locale, {
      timeZone: session.user.timezone,
      dateStyle: 'medium',
      timeStyle: 'short',
    })
  return (
    <section className="release-sheet">
      <button type="button" onClick={back} className="button compact release-back">
        <ArrowLeft size={16} />
        {t('title')}
      </button>
      <header>
        <h2>{r.name}</h2>
        <State release={r} />
        {!!r.archived_at && <span className="muted small">{t('archiveBadge')}</span>}
      </header>
      {r.merged_into_id ? (
        <div>
          <p>{t('merged')}</p>
          <button type="button" className="button" onClick={() => go(r.merged_into_id!)}>
            {t('selectTarget')}
          </button>
        </div>
      ) : (
        <>
          {!!r.description && <p className="release-description">{r.description}</p>}
          <div className="release-period muted small">
            {r.start_date && (
              <span>
                {t('start')} · {r.start_date}
              </span>
            )}
            {r.target_date && (
              <span>
                {t('target')} · {r.target_date}
              </span>
            )}
            {r.released_at && (
              <span>
                {t('actual')} · {when(r.released_at)}
              </span>
            )}
          </div>
          {ready.isError ? (
            <Problem reason={ready.error} retry={() => void ready.refetch()} />
          ) : (
            review && <Progress review={review} />
          )}
          <div className="release-actions">
            <FeatureGate module="INTEGRATIONS">
              <button type="button" className="button compact" onClick={() => openNotes(true)}>
                <FileText size={15} aria-hidden />
                {td('notes')}
              </button>
            </FeatureGate>
            {manage &&
              (r.archived_at ? (
                action('restore')
              ) : (
                <>
                  {planned && review?.preview_token && review.progress !== null && action('publish')}
                  {planned && action('edit')}
                  {planned && action('merge')}
                  {action('archive')}
                  {planned && action('delete')}
                </>
              ))}
          </div>
          {notes && (
            <FeatureGate module="INTEGRATIONS">
              <Suspense fallback={<Loading />}>
                <Notes release={r} manage={manage} close={() => openNotes(false)} />
              </Suspense>
            </FeatureGate>
          )}
          {review && (
            <>
              {review.development && (
                <p className={review.development.incomplete ? 'note warning' : 'small muted'}>
                  {review.development.incomplete && <strong>{t('incomplete')} · </strong>}
                  {t('lastSync')} ·{' '}
                  {review.development.last_sync_at ? when(review.development.last_sync_at) : '—'}
                </p>
              )}
              {review.warnings
                .filter((w) => w.kind !== 'OPEN' && w.kind !== 'SUBTASK')
                .map((w) => {
                  const issue = review.development?.issues.find((i) => i.id === w.issue_id)
                  return (
                    <p key={w.id} className="small">
                      {t(w.kind)}{' '}
                      {issue && (
                        <IssueLink issueKey={issue.key}>
                          {issue.key} · {issue.summary}
                        </IssueLink>
                      )}
                    </p>
                  )
                })}
            </>
          )}
          {review && planned && (!!review.open.length || !!review.subtasks.length) && (
            <details className="release-risk">
              <summary>
                {[
                  review.open.length ? t('handling') + ' · ' + review.open.length : null,
                  review.subtasks.length ? t('children') + ' · ' + review.subtasks.length : null,
                ]
                  .filter(Boolean)
                  .join(' / ')}
              </summary>
              {!!review.open.length && <Items issues={review.open} />}
              {!!review.subtasks.length && (
                <>
                  <h3>{t('children')}</h3>
                  <Items issues={review.subtasks} />
                </>
              )}
            </details>
          )}
          <div className="view-tabs">
            {(['FIX', 'AFFECTS', 'snapshot'] as const).map(
              (k) =>
                (k !== 'snapshot' || snapshot) && (
                  <button
                    type="button"
                    className={'view-tab' + (k === tab ? ' active' : '')}
                    aria-pressed={k === tab}
                    key={k}
                    onClick={() => select(k)}
                  >
                    {t(k)}
                  </button>
                ),
            )}
          </div>
          {tab === 'snapshot' && snapshot ? (
            <>
              <p className="small muted">{when(snapshot.created_at)}</p>
              {snapshot.decision.reason && <p className="release-description">{snapshot.decision.reason}</p>}
              <Items issues={snapshot.items} />
            </>
          ) : (
            <>
              <Items issues={list.items} />
              <More list={list} />
            </>
          )}
        </>
      )}
    </section>
  )
}

export default function Releases({ project }: { project: ProjectDetail }) {
  const t = useText(releaseText)
  const [params, setParams] = useSearchParams()
  const td = useText(deliveryText),
    [metrics, showMetrics] = useState(false)
  const archived = params.get('archived') === 'true'
  const id = params.get('release_id')
  const [editor, edit] = useState<Editor | null>(null)
  const { notify } = useSite()
  const manage = !project.archived_at && hasProjectPermission(project, 'release.manage')
  const directory = usePages<Release>('/projects/' + project.id + '/releases?archived=' + archived)
  const invalidate = useInvalidate()
  function go(id?: string, showArchive = archived) {
    const next = new URLSearchParams()
    if (showArchive) next.set('archived', 'true')
    if (id) next.set('release_id', id)
    setParams(next)
  }
  async function saved(selected?: string) {
    await invalidate('/projects/', '/releases/', '/issues/', '/boards/', '/search', '/home', '/audit')
    notify(t(editor?.action === 'publish' ? 'published' : editor?.action === 'merge' ? 'merged' : 'changed'))
    edit(null)
    go(selected)
  }
  return (
    <div className={'release-view' + (id ? ' has-release' : '')}>
      <div className="release-toolbar">
        <h2>{t(archived ? 'archived' : 'title')}</h2>
        <button type="button" className="button" onClick={() => go(undefined, !archived)}>
          {archived ? <ArrowLeft size={15} /> : <Archive size={15} />}
          {t(archived ? 'all' : 'archived')}
        </button>
        <FeatureGate module="INTEGRATIONS">
          <button type="button" className="button" onClick={() => showMetrics(true)}>
            <ChartNoAxesCombined size={16} aria-hidden />
            {td('metrics')}
          </button>
        </FeatureGate>
        {manage && !archived && (
          <button type="button" className="button primary" onClick={() => edit({ action: 'create' })}>
            <Plus size={16} />
            {t('create')}
          </button>
        )}
      </div>
      <div className="release-body">
        <div className="release-list">
          {directory.isError ? (
            <Problem reason={directory.error} retry={() => void directory.refetch()} />
          ) : directory.isPending ? (
            <Loading />
          ) : (
            !directory.items.length && <p className="muted">{t('empty')}</p>
          )}
          {directory.items.map((r) => (
            <button
              type="button"
              key={r.id}
              aria-label={t('open') + ' ' + r.name}
              aria-pressed={r.id === id}
              onClick={() => go(r.id)}
            >
              <strong>{r.name}</strong>
              <span>
                <State release={r} />
                <small>{r.target_date}</small>
              </span>
            </button>
          ))}
          <More list={directory} />
        </div>
        {id ? (
          <Sheet key={id} id={id} back={() => go()} go={go} manage={manage} edit={edit} />
        ) : (
          <Blank icon={Package} title={t('title')} hint={t('newHint')} />
        )}
      </div>
      {metrics && (
        <FeatureGate module="INTEGRATIONS">
          <Suspense fallback={<Loading />}>
            <Metrics project={project.id} close={() => showMetrics(false)} />
          </Suspense>
        </FeatureGate>
      )}
      {editor && manage && (
        <ReleaseForms editor={editor} close={() => edit(null)} project={project.id} saved={saved} />
      )}
    </div>
  )
}
