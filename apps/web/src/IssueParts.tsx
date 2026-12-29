import {
  ArrowDown, ArrowUp, Bookmark, Bug, Check, ChevronDown, ChevronsUp, Circle, CircleCheck,
  CircleDot, CircleEllipsis, CornerDownLeft,
  Equal, Flag, Maximize2, Plus, Square, Workflow, X, Zap, type LucideIcon,
} from 'lucide-react'
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { DictionaryEntry, IssueDetail, IssueType, ProjectDetail, Status } from '../../../packages/contracts/src/types.js'
import { failure } from './identity'
import { useIssues, useRefreshIssues, useStatusAction } from './issue-context'
import { defaultIssueType, statusTone, todayAt, validSummary, type MoveSubject } from './issue-model'
import { issueText } from './issue-text'
import { common, useLocale, useText } from './locale'
import { useCatalogLabel } from './project-context'
import { hasProjectPermission } from './projects'
import { Problem, Submit } from './ui'
import { useCommand, useSite } from './work-context'

const typeIcons: Record<string, LucideIcon> = {
  STORY: Bookmark, BUG: Bug, SUBTASK: Workflow, TASK: Check, EPIC: Zap,
}
const priorityIcons: Record<string, LucideIcon> = {
  LOW: ArrowDown, NORMAL: Equal, HIGH: ArrowUp, CRITICAL: ChevronsUp,
}
const statusIcons = { todo: Circle, progress: CircleDot, review: CircleEllipsis, done: CircleCheck }

export function StatusIcon({ tone, size = 14 }: { tone: keyof typeof statusIcons; size?: number }) {
  const Icon = statusIcons[tone]
  return <Icon size={size} aria-hidden />
}

export function TypeIcon({ type, text }: { type: Pick<IssueType, 'code' | 'name' | 'name_en'>; text?: boolean }) {
  const name = useCatalogLabel()(type)
  const code = type.code.toUpperCase()
  const Icon = typeIcons[code] ?? Square
  return <span className="issue-type" title={name}>
    <span className={'type-tile type-' + code.toLowerCase()}><Icon size={12} aria-hidden /></span>
    <span className={text ? '' : 'sr-only'}>{name}</span>
  </span>
}

export function Priority({ priority, text = true }: { priority: DictionaryEntry; text?: boolean }) {
  const name = useCatalogLabel()(priority)
  const code = priority.code.toUpperCase()
  const Icon = priorityIcons[code] ?? Equal
  return <span className={'priority priority-' + code.toLowerCase()} title={name}>
    <Icon size={17} aria-hidden /><span className={text ? '' : 'sr-only'}>{name}</span>
  </span>
}

export function StatusBadge({ status, interactive = false }: { status: Status; interactive?: boolean }) {
  const label = useCatalogLabel()
  const tone = statusTone(status)
  return <span className={'status-badge status-' + tone}>
    <StatusIcon tone={tone} />{label(status)}
    {interactive && <ChevronDown size={14} aria-hidden />}
  </span>
}

export function MoveButton({ issue, allowed }: { issue: MoveSubject; allowed: boolean }) {
  const t = useText(issueText)
  const label = useCatalogLabel()
  const { busy, open } = useStatusAction(issue)
  if (!allowed) return <StatusBadge status={issue.status} />
  return <button type="button" className="status-action" aria-disabled={busy} aria-haspopup="dialog"
    title={t('changeStatus')} aria-label={t('changeStatus') + ' · ' + issue.key + ' · ' + label(issue.status)}
    onClick={open}>
    <StatusBadge status={issue.status} interactive />
  </button>
}

export function Due({ value, done, icon: Icon }: { value?: string | null; done?: boolean; icon?: LucideIcon }) {
  const { locale } = useLocale()
  const { session } = useSite()
  const t = useText(issueText)
  if (!value) return <span className="muted">—</span>
  const today = todayAt(session.user.timezone)
  const late = !done && value < today
  const label = value === today ? t('today') : new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-GB', {
    day: 'numeric', month: 'short', timeZone: 'UTC',
    ...(today.slice(0, 4) === value.slice(0, 4) ? {} : { year: 'numeric' }),
  }).format(new Date(value))
  return <time dateTime={value} className={'due' + (late ? ' overdue' : '')} title={late ? t('overdue') + ' · ' + value : value}>
    {Icon && <Icon aria-hidden size={14} />}
    {late && <span className="sr-only">{t('overdue')} · </span>}{label}
  </time>
}

export function FlagMark({ text = false }: { text?: boolean }) {
  const t = useText(issueText)
  return <span className="flag-mark" title={t('flagged')}>
    <Flag size={14} fill="currentColor" aria-hidden />
    <span className={text ? '' : 'sr-only'}>{t('problem')}</span>
  </span>
}

export function QuickCreate({ project }: { project: ProjectDetail }) {
  const [mode, setMode] = useState<'idle' | 'editing' | 'closed'>('idle')
  const formRef = useRef<HTMLFormElement>(null)
  const [summary, setSummary] = useState('')
  const [invalid, setInvalid] = useState(false)
  const { create } = useIssues()
  const refresh = useRefreshIssues()
  const { notify } = useSite()
  const t = useText(issueText)
  const base = useText(common)
  const type = defaultIssueType(project.types)
  const save = useCommand<IssueDetail>(async (response) => {
    await refresh(response)
    notify(t('created') + ' · ' + response.key)
    setSummary('')
    setMode('closed')
  })
  useLayoutEffect(() => {
    if (mode === 'editing') formRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [mode, invalid, save.isError])
  if (!create || !hasProjectPermission(project, 'issue.create')) return null
  function close() {
    setMode('closed')
    setSummary('')
    setInvalid(false)
    save.reset()
  }
  function expand() {
    setMode('closed')
    save.reset()
    create?.({ projectId: project.id, summary })
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (save.isPending) return
    if (!validSummary(summary)) {
      setInvalid(true)
      event.currentTarget.querySelector('input')?.focus()
      return
    }
    if (!type) { expand(); return }
    save.mutate({ path: '/projects/' + project.id + '/issues', options: {
      method: 'POST', body: { summary: summary.trim(), type_id: type.id },
    } }, { onError: (reason) => { if (failure(reason).status === 422) expand() } })
  }
  if (mode !== 'editing') return <button className="quick-trigger" type="button" autoFocus={mode === 'closed'}
    onClick={() => setMode('editing')}>
    <Plus size={16} aria-hidden />{t('newIssue')}
  </button>
  return <form ref={formRef} className="quick-form" onSubmit={submit} noValidate aria-label={t('quick')}>
    <input className="control" autoFocus autoComplete="off" required placeholder={t('summaryExample')}
      aria-label={t('summary')} value={summary} aria-invalid={invalid} onChange={(event) => {
        setSummary(event.target.value)
        setInvalid(false)
      }} onKeyDown={(event) => { if (event.key === 'Escape' && !save.isPending) close() }} />
    {invalid && <span role="alert" className="field-error">{t('summaryInvalid')}</span>}
    {save.isError && <Problem reason={save.error} />}
    <div className="quick-actions">
      <Submit busy={save.isPending} icon={CornerDownLeft}>{base('create')}</Submit>
      <button className="icon-button" disabled={save.isPending} onClick={expand} type="button"
        title={t('moreFields')} aria-label={t('moreFields')}><Maximize2 size={16} /></button>
      <button className="icon-button" disabled={save.isPending} onClick={close} type="button"
        title={base('cancel')} aria-label={base('cancel')}><X size={17} /></button>
    </div>
  </form>
}
