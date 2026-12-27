import { Temporal } from '@js-temporal/polyfill'
import { ChevronRight, History, ListFilter, RotateCcw } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { AuditEntry } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { useLocale, useText, useTitle } from './locale'
import { canManageTeam } from './organization'
import { projectText } from './project-text'
import { formatDate } from './projects'
import { errorText, teamText } from './team-text'
import { Blank, Dialog, More, Problem } from './ui'
import { usePages, useSite } from './work-context'

const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const auditFields = {
  from: 'since', to: 'through', actor_id: 'actorId', action: 'action', target_type: 'targetType', target_id: 'targetId',
} as const
const fields = Object.keys(auditFields) as (keyof typeof auditFields)[]

function AuditDetails({ item, close }: { item: AuditEntry; close: () => void }) {
  const { session } = useSite()
  const t = useText(projectText)
  const error = useText(errorText)
  const { locale } = useLocale()
  return <Dialog size="wide" title={t('showChanges')} onClose={close}>
    <dl className="profile-data audit-details">
      <dt>{t('when')}</dt><dd>{formatDate(item.occurred_at, locale, session.user.timezone, true)}</dd>
      <dt>{t('action')}</dt><dd>{item.action}</dd>
      <dt>{t('actor')}</dt><dd>{item.actor_id ?? t('system')}</dd>
      <dt>{t('result')}</dt><dd>{t(item.outcome)}</dd>
      <dt>{t('targetType')}</dt><dd>{item.target_type}</dd>
      <dt>{t('targetId')}</dt><dd>{item.target_id ?? '—'}</dd>
      <dt>{error('trace')}</dt><dd><code>{item.trace_id}</code></dd>
    </dl>
    {Object.keys(item.changes).length > 0 && <>
      <h3>{t('changes')}</h3>
      <pre className="audit-changes">{JSON.stringify(item.changes, null, 2)}</pre>
    </>}
  </Dialog>
}

function asInput(value: string, zone: string) {
  try {
    return Temporal.Instant.from(value).toZonedDateTimeISO(zone).toPlainDateTime().toString({ smallestUnit: 'minute' })
  } catch {
    return ''
  }
}

export default function Audit() {
  const t = useText(projectText)
  const team = useText(teamText)
  const { locale } = useLocale()
  const { tenant, session: { user } } = useSite()
  const [values, setValues] = useSearchParams()
  const [selected, setSelected] = useState<AuditEntry | null>(null)
  const [open, setOpen] = useState(values.size > 0)
  const [issue, setIssue] = useState<'orderDate' | 'invalidId' | null>(null)
  const query = new URLSearchParams()
  for (const field of fields) if (values.get(field)) query.set(field, values.get(field)!)
  const allowed = canManageTeam(tenant.role)
  const feed = usePages<AuditEntry>('/audit' + (query.size ? '?' + query.toString() : ''), allowed)
  useTitle(team('audit'))
  function clear() {
    setValues({})
    setIssue(null)
    setOpen(false)
  }
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = new URLSearchParams()
    const data = new FormData(event.currentTarget)
    for (const field of fields) {
      const value = String(data.get(field) ?? '').trim()
      if (!value) continue
      if ((field === 'target_id' || field === 'actor_id') && !idPattern.test(value)) {
        setIssue('invalidId')
        const input = event.currentTarget.elements.namedItem(field)
        if (input instanceof HTMLElement) input.focus()
        return
      }
      result.set(field, field === 'from' || field === 'to'
        ? Temporal.PlainDateTime.from(value).toZonedDateTime(user.timezone).toInstant().toString()
        : value)
    }
    const from = result.get('from')
    const to = result.get('to')
    if (from && to && Temporal.Instant.compare(from, to) >= 0) { setIssue('orderDate'); return }
    setIssue(null)
    setValues(result)
  }

  if (!allowed) return <Problem reason={{ status: 403 }} />
  return <section className="page audit-page">
    <header className="page-head">
      <h1>{team('audit')}</h1>
      <button className="button" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ListFilter size={16} aria-hidden />{t('filters')}{query.size > 0 && <span className="badge blue">{query.size}</span>}
      </button>
    </header>
    {open && <form className="audit-filters bordered" key={query.toString()} onSubmit={apply}>
      {fields.map((field) => {
        const isDate = field === 'from' || field === 'to'
        const value = query.get(field) ?? ''
        return <label className="field" key={field}>
          {t(auditFields[field])}{isDate && ' · ' + user.timezone}
          <input className="control" name={field} type={isDate ? 'datetime-local' : 'text'}
            defaultValue={isDate ? asInput(value, user.timezone) : value} />
        </label>
      })}
      <div className="audit-filter-actions">
        <button className="button primary compact" type="submit">{t('apply')}</button>
        <button className="button plain compact" type="button" onClick={clear}><RotateCcw size={14} />{t('reset')}</button>
        {issue && <span className="field-error" role="alert">{t(issue)}</span>}
      </div>
    </form>}
    {feed.isPending && <Loading />}
    {feed.isError && <Problem reason={feed.error} retry={() => void feed.refetch()} />}
    {feed.isSuccess && (!feed.items.length
      ? query.size > 0 ? <Blank title={t('noAuditMatches')} icon={History}>
          <button type="button" className="button" onClick={clear}>{t('reset')}</button>
        </Blank>
        : <Blank title={t('noAudit')} hint={t('noAuditHint')} icon={History} />
      : <>
        <div className="audit-line audit-header">
          <span>{t('when')}</span><span>{t('action')}</span><span>{t('target')}</span><span>{t('result')}</span>
        </div>
        {feed.items.map((entry) => <button className="audit-line" key={entry.id} type="button" onClick={() => setSelected(entry)}>
          <span>{formatDate(entry.occurred_at, locale, user.timezone, true)}</span>
          <strong>{entry.action}</strong>
          <span className="person-copy">
            <span>{entry.target_type}</span>
            <span className="person-extra truncate">{entry.target_id}</span>
          </span>
          <span><span className={'badge ' + (entry.outcome === 'SUCCESS' ? 'positive' : 'amber')}>{t(entry.outcome)}</span></span>
          <ChevronRight size={16} aria-label={t('showChanges')} />
        </button>)}
        <More list={feed} />
      </>)}
    {selected && <AuditDetails item={selected} close={() => setSelected(null)} />}
  </section>
}
