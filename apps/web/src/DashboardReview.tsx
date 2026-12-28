import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, GitCompareArrows, LockKeyhole } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import type { Dashboard, ReviewedLayout } from '../../../packages/contracts/src/dashboards.js'
import { analyticsText } from './analytics-text'
import {
  compareLayout,
  draftSources,
  layoutChanged,
  revisedLayout,
  type LayoutDraft,
  type LayoutRow,
  type Variant,
} from './dashboard-layout'
import { dashboardText } from './dashboard-text'
import { Loading } from './frame'
import { failure } from './identity'
import { useLocale, useText } from './locale'
import { useProjects } from './project-context'
import { Problem } from './ui'
import { useSite } from './work-context'

function Choice({ row, label }: { row?: LayoutRow; label: string }) {
  const t = useText(dashboardText)
  const a = useText(analyticsText)
  const { locale } = useLocale()
  const { items } = useProjects()
  const slot = row?.slot
  if (!slot || 'restricted' in slot)
    return (
      <div className="layout-option">
        <span className="small muted">{label}</span>
        <strong>{slot ? t('unavailable') : t('missingSlot')}</strong>
      </div>
    )
  const project = slot.source_type === 'PROJECT' ? items.find((p) => p.id === slot.source_id) : undefined
  const source =
    slot.source_type === 'PROJECT'
      ? t('project')
      : slot.source_type === 'FILTER'
        ? t('filterSource')
        : t('board')
  return (
    <div className="layout-option">
      <span className="small muted">{label}</span>
      <strong>{slot.title}</strong>
      <span className="small">
        {t(slot.type)} · {slot.width} × {slot.height}
      </span>
      <details className="small">
        <summary>{t('compareSettings')}</summary>
        <p>
          {source} · {project ? project.key + ' · ' + project.name : slot.source_id}
        </p>
        <p>
          {a(slot.metric)} ·{' '}
          {a(slot.period === 'ALL' ? 'ALL' : slot.period === 'CREATED' ? 'CREATEDperiod' : 'UPDATEDperiod')} ·{' '}
          {slot.days.toLocaleString(locale)}
        </p>
        {slot.overdue && <p>{a('overdue')}</p>}
        {slot.group_fields.length > 0 && <p>{slot.group_fields.map((field) => a(field)).join(' → ')}</p>}
        {slot.filter_jql && <code>{slot.filter_jql}</code>}
      </details>
    </div>
  )
}

type Props = {
  dashboard: Dashboard
  draft: LayoutDraft
  onMerge: (dashboard: Dashboard, draft?: LayoutDraft) => void
}
function Compare({
  draft,
  onMerge,
  review,
}: {
  draft: LayoutDraft
  onMerge: Props['onMerge']
  review: ReviewedLayout
}) {
  const t = useText(dashboardText)
  const { locale } = useLocale()
  const result = compareLayout(draft, review)
  const [choices, choose] = useState<Partial<Record<string, Variant>>>({})
  const [order, arrange] = useState<Variant>(result.preferredOrder)
  const merged = revisedLayout(result, choices, order)
  const dirty = layoutChanged(merged)
  const full = merged.rows.length > 24
  const changes = result.rows.filter((row) => row.kind === 'mine' || row.kind === 'conflict')
  return (
    <section className="layout-review" aria-labelledby="layout-compare">
      <header>
        <h2 id="layout-compare">{t('review')}</h2>
        <span className="badge">
          {t('version')} {draft.version.toLocaleString(locale)} →{' '}
          {review.current.version.toLocaleString(locale)}
        </span>
      </header>
      {changes.length > 0 && <p>{t('reviewHint')}</p>}
      {result.rows.some((r) => r.kind === 'hidden') && (
        <p className="note">
          <LockKeyhole size={18} aria-hidden />
          {t('redacted')}
        </p>
      )}
      {changes.map(({ key, mine, current, kind }, index) => {
        const value = choices[key] ?? (kind === 'conflict' ? 'current' : 'mine')
        const number = (index + 1).toLocaleString(locale)
        const change = (variant: Variant) => choose((v) => ({ ...v, [key]: variant }))
        return (
          <div className="layout-change" key={key}>
            <Choice row={current} label={t('current')} />
            <Choice row={mine} label={t('mine')} />
            {kind === 'conflict' ? (
              <label className="field">
                {t('take')} · {number}
                <select className="control" value={value} onChange={(e) => change(e.target.value as Variant)}>
                  <option value="current">{t('current')}</option>
                  <option value="mine">{t('mine')}</option>
                </select>
              </label>
            ) : (
              <label className="layout-checkbox">
                <input
                  type="checkbox"
                  checked={value === 'mine'}
                  onChange={(e) => change(e.target.checked ? 'mine' : 'current')}
                />
                {t(!mine ? 'keepDeletion' : !current ? 'include' : 'keepEdit')} · {number}
              </label>
            )}
          </div>
        )
      })}
      {result.orderChanged && (
        <label className="field layout-order">
          {t('order')}
          <select className="control" value={order} onChange={(e) => arrange(e.target.value as Variant)}>
            <option value="current">{t('current')}</option>
            <option value="mine">{t('mine')}</option>
          </select>
        </label>
      )}
      <div className="layout-summary" aria-live="polite" aria-atomic="true">
        <h3>
          {t('previewChanges')} · {merged.rows.length.toLocaleString(locale)} / 24
        </h3>
        {!merged.rows.length ? (
          <p>{t('noWidgets')}</p>
        ) : (
          <ol>
            {merged.rows.map(({ key, slot }) => (
              <li key={key}>
                <span>{'restricted' in slot ? t('unavailable') : slot.title}</span>
                <span className="small muted">
                  {slot.width} × {slot.height}
                </span>
              </li>
            ))}
          </ol>
        )}
        {full && <p className="field-error">{t('tooMany')}</p>}
        {!dirty && <p>{t('noChange')}</p>}
      </div>
      <div className="layout-action">
        <button
          type="button"
          className="button primary"
          disabled={!dirty || full}
          onClick={() => onMerge(review.current, merged)}
        >
          <GitCompareArrows size={16} aria-hidden />
          {t('draftAction')}
        </button>
        <span className="small muted">{t('draftReview')}</span>
      </div>
      <div className="layout-action">
        <button
          type="button"
          className="button"
          aria-describedby="layout-discard"
          onClick={() => onMerge(review.current)}
        >
          {t('reload')}
        </button>
        <span className="small muted" id="layout-discard">
          {t('replaceHint')}
        </span>
      </div>
    </section>
  )
}

export function DashboardReview({ dashboard, draft, onMerge }: Props) {
  const { key, api, path } = useSite()
  const t = useText(dashboardText)
  const route = '/dashboards/' + dashboard.id + '/review'
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    title.current?.focus()
  }, [])
  // No widget title or filter expression in query keys or persistent storage.
  const check = useQuery({
    queryKey: [...key, route, draft.version, dashboard.version],
    gcTime: 0,
    queryFn: ({ signal }) =>
      api.request<ReviewedLayout>(route, { method: 'POST', signal, body: draftSources(draft) }),
  })
  const denied = [401, 403, 404].includes(failure(check.error).status ?? 0)
  const block =
    check.data && (check.data.current.role === 'VIEW' || check.data.current.version < dashboard.version)
  return (
    <section className="page dashboard-page">
      <Link className="dashboard-back" to={path('/dashboards')}>
        <ArrowLeft size={15} aria-hidden />
        {t('all')}
      </Link>
      <h1 ref={title} tabIndex={-1}>
        {denied ? t('dashboards') : (check.data?.current.name ?? dashboard.name)}
      </h1>
      <p role="alert" className="note">
        {t(denied ? 'restrict' : 'conflict')}
      </p>
      {check.isError ? (
        <Problem reason={check.error} retry={() => void check.refetch()} />
      ) : !check.data ? (
        <Loading />
      ) : block ? (
        <Problem reason={{ status: 409 }} retry={() => void check.refetch()}>
          {t('outdated')}
        </Problem>
      ) : (
        <Compare key={check.data.current.version} review={check.data} draft={draft} onMerge={onMerge} />
      )}
    </section>
  )
}
