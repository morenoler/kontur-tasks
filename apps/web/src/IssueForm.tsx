import {ordinaryType} from '../../../packages/contracts/src/ops-options.js'
import { FieldInputs, FieldText, useConfiguration, useCustomDraft } from './CustomFields'
import type { Values } from './field-model'
import { ChevronDown, CircleAlert, LoaderCircle, SquarePen, Timer, UserRound } from 'lucide-react'
import { FeatureGate } from './features'
import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import type { IssueDetail, ProjectDetail, Person } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { failure } from './identity'
import { useIssue, useIssueNavigation, useRefreshIssues } from './issue-context'
import {
  acceptsParent, allowedParent, changedFields, createBody, defaultIssueType, durationValue, extractFields,
  isEpic, isSubtask, issueRoute, prepareFields, secondsText, validKey, validPeriod, validSummary,
  type IssueField, type IssueFields, type NewIssue,
} from './issue-model'
import { Priority, TypeIcon } from './IssueParts'
import { TagInputs, useTags, type Tags } from './IssueTags'
import { issueText } from './issue-text'
import { common, useLocale, useText } from './locale'
import { MarkdownEditor } from './Markdown'
import { errorKey } from './organization'
import { ProjectMark, useCatalogLabel, useProject, useProjects } from './project-context'
import { hasProjectPermission } from './projects'
import { teamText } from './team-text'
import { Avatar, Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useDebounced, usePages, useRefreshAccess, useSite } from './work-context'

const EditorEntry = lazy(() => import('./AiEditor'))

interface FormProps {
  initial?: NewIssue
  editing?: IssueDetail
  close: () => void
}

interface EditorProps extends FormProps {
  project: ProjectDetail
  changeProject: (id: string, values: IssueFields) => void
  kept: Partial<IssueFields>
  markDirty: () => void
  lock: (busy: boolean) => void
  cancel: () => void
}

function Conflict({ before, now, draft, project, custom, tags }: {
  before: IssueDetail; now: IssueDetail; draft: IssueFields; project: ProjectDetail; custom: Values; tags: Tags
}) {
  const t = useText(issueText)
  const base = useText(common)
  const label = useCatalogLabel()
  const changed = Object.keys(changedFields(before, now)) as IssueField[]
  const extra = now.custom_fields.filter(field => JSON.stringify(field.value) !==
    JSON.stringify(before.custom_fields.find(f => f.id === field.id)?.value))
  const groups = (['labels', 'components'] as const).flatMap(field => {
    const read = (issue: IssueDetail) => field === 'labels' ? issue.labels : issue.components.map(c => c.name)
    const from = read(before), to = read(now)
    if (JSON.stringify(from) === JSON.stringify(to)) return []
    const mine = field === 'labels' ? tags.body.labels : tags.body.component_ids && tags.selected.map(c => c.name)
    return [{ field, from, to, mine }]
  })
  function value(key: IssueField, item: IssueFields) {
    const raw = item[key]
    if (raw === null || raw === '') return '—'
    if (typeof raw === 'boolean') return base(raw ? 'yes' : 'no')
    if (key === 'assignee_id' || key === 'reporter_id') {
      return project.members.find(({ id }) => id === raw)?.name ?? String(raw)
    }
    if (key === 'priority_id') {
      const match = project.priorities.find(({ id }) => id === raw)
      if (match) return label(match)
    }
    if (key === 'parent_id') {
      if (raw === before.parent_id && before.parent) return before.parent.key
      if (raw === now.parent_id && now.parent) return now.parent.key
    }
    if (key === 'security_level_id') {
      if(raw === before.security_level_id) return before.security_level?.name
      if(raw === now.security_level_id) return now.security_level?.name
    }
    return String(raw)
  }
  return <section className="conflict" role="alert">
    <strong>{t('conflict')}</strong>
    <p>{t('mergeHint')}</p>
    {!changed.length && !extra.length && !groups.length && <span>{t('conflictEmpty')} · {label(now.status)}</span>}
    {groups.map(row => <div className="conflict-diff" key={row.field}>
      <strong>{t(row.field)}</strong>
      <span>{t('before')}</span><pre>{row.from.join(', ') || '—'}</pre>
      <span>{t('now')}</span><pre>{row.to.join(', ') || '—'}</pre>
      {row.mine && <><span>{t('local')}</span><pre>{row.mine.join(', ') || '—'}</pre></>}
    </div>)}
    {extra.map(field => <div className="conflict-diff" key={field.id}>
      <strong>{field.name}</strong>
      <span>{t('before')}</span><pre><FieldText field={field} value={before.custom_fields.find(f=>f.id===field.id)?.value??null} project={project}/></pre>
      <span>{t('now')}</span><pre><FieldText field={field} project={project}/></pre>
      {Object.hasOwn(custom,field.id)&&<><span>{t('local')}</span><pre><FieldText field={field} value={custom[field.id]} project={project}/></pre></>}
    </div>)}
    {changed.map((key) => (
      <div key={key} className="conflict-diff">
        <strong>{t(key)}</strong>
        <span>{t('before')}</span><pre>{value(key, before)}</pre>
        <span>{t('now')}</span><pre>{value(key, now)}</pre>
        {before[key] !== draft[key] && <><span>{t('local')}</span><pre>{value(key, draft)}</pre></>}
      </div>
    ))}
  </section>
}

function Editor({ project, initial, editing, kept, changeProject, close, cancel, markDirty, lock }: EditorProps) {
  const t = useText(issueText)
  const base = useText(common)
  const team = useText(teamText)
  const { locale } = useLocale()
  const label = useCatalogLabel()
  const prefix = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const { session, path, notify } = useSite()
  const projects = useProjects()
  const navigate = useNavigate()
  const { state, replace } = useIssueNavigation('')
  const refresh = useRefreshIssues()
  const refreshAccess = useRefreshAccess()
  const current = useIssue(editing?.key ?? '')
  const latest = current.data ?? editing
  const writable = latest?.permissions ?? project.permissions
  const baseline = prepareFields(project, session.user.id)
  const [values, setValues] = useState<IssueFields>(() => editing ? extractFields(editing) :
    { ...prepareFields(project, session.user.id, initial), ...kept })
  const tags = useTags(project.id, editing, markDirty)
  const [autoAssign, setAutoAssign] = useState(!editing && !kept.assignee_id)
  const [typeId, setTypeId] = useState(() => editing?.type_id ?? defaultIssueType(project.types.filter(ordinaryType), initial)?.id ?? '')
  const type = project.types.find((value) => value.id === typeId)
  // A subtask derives its audience from its parent. Omit even an explicit null override.
  if (isSubtask(type)) baseline.security_level_id = null
  const canRestrict = writable.includes('issue.set_security') && !isSubtask(type)
  const levels = usePages<Person>('/projects/' + project.id + '/available-levels?limit=100', canRestrict)
  const fixedParent = initial?.parent ?? editing?.parent
  const [parent, setParent] = useState(fixedParent?.key ?? '')
  const [estimates, setEstimates] = useState(() => ({
    original_seconds: secondsText(values.original_seconds, locale),
    remaining_seconds: secondsText(values.remaining_seconds, locale),
  }))
  const [checked, setChecked] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [points, setPoints] = useState(values.points?.toString() ?? '')
  const parentKey = parent.trim().toUpperCase()
  const lookup = useDebounced(parentKey, 320)
  const changingParent = !!parentKey && parentKey !== fixedParent?.key
  const parentInfo = useIssue(lookup, changingParent && validKey(lookup) && parentKey === lookup)
  const parentLoading = changingParent && validKey(parentKey) && (lookup !== parentKey || parentInfo.isFetching)
  const parentCandidate = changingParent ? parentInfo.data : fixedParent
  const parentAllowed = !changingParent || (!!type && !!parentInfo.data && !parentInfo.isError && allowedParent({
    id: editing?.id ?? '', project_id: project.id, type,
  }, parentInfo.data))
  const draft: IssueFields = {
    ...values, summary: values.summary.trim(),
    security_level_id: isSubtask(type) ? editing?.security_level_id ?? null : values.security_level_id,
    parent_id: isEpic(type) || !parentKey ? null : parentCandidate?.id ?? null,
    original_seconds: durationValue(estimates.original_seconds),
    remaining_seconds: durationValue(estimates.remaining_seconds),
    points: points.trim() ? Number(points.replace(',', '.')) : null,
  }
  const config = useConfiguration(project.id, typeId, editing?.id, latest?.version)
  const extra = useCustomDraft(config.data?.fields ?? [])
  const changes = editing ? { ...changedFields(editing, draft), ...extra.body, ...tags.body } : null
  const canEdit = editing ? writable.includes('issue.edit') : writable.includes('issue.create')
  const canAssign = writable.includes('issue.assign')
  const canReport = writable.includes('issue.report_as')
  const assignable = project.members.filter((person) => person.assignable)
  const assignee = project.members.find(({ id }) => id === values.assignee_id)
  const priority = project.priorities.find(({ id }) => id === values.priority_id)
  const length = Array.from(draft.summary).length
  const eligibleSelf = assignable.some(({ id }) => id === session.user.id)
  const save = useCommand<IssueDetail>(async (response) => {
    if (editing && response.security_level_id !== editing.security_level_id) await refreshAccess(true)
    else await refresh(response)
    notify(t(editing ? 'saved' : 'created') + ' · ' + response.key)
    close()
    if (!editing) navigate(path(issueRoute(response.key)), { replace, state })
  })
  const stale = Boolean(editing && latest && latest.version !== editing.version)
  const readingNew = errorKey(save.error) === 'stale' && !stale
  const denied = current.isError && ['denied', 'missing'].includes(errorKey(current.error))
  useEffect(() => {
    const form = formRef.current
    if (!form || !save.isError || errorKey(save.error) === 'stale') return
    const field = form.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled)')
    const target = field?.closest('.field') ?? form.querySelector(':scope > .problem')
    field?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  }, [save.error, save.isError])
  function update<K extends IssueField>(key: K, value: IssueFields[K]) {
    setValues((old) => ({ ...old, [key]: value }))
    markDirty()
  }
  const invalid: Partial<Record<IssueField | 'type_id', keyof typeof issueText>> = {}
  if (!type) invalid.type_id = 'required'
  if (!validSummary(draft.summary)) invalid.summary = 'summaryInvalid'
  if (Array.from(draft.description).length > 100_000) invalid.description = 'descriptionInvalid'
  if (!isEpic(type)) {
    if (isSubtask(type) && !parentKey) invalid.parent_id = 'parentRequired'
    else if (parentKey && !parentAllowed) invalid.parent_id = 'parentInvalid'
  }
  if (!validPeriod(draft.start_date, draft.due_date)) invalid.due_date = 'dateInvalid'
  if (draft.points !== null && (!Number.isFinite(draft.points) || draft.points < 0)) invalid.points = 'numberInvalid'
  if (Number.isNaN(draft.original_seconds)) invalid.original_seconds = 'durationInvalid'
  if (Number.isNaN(draft.remaining_seconds)) invalid.remaining_seconds = 'durationInvalid'

  function message(key: keyof typeof invalid) {
    const problem = invalid[key]
    if (problem && checked) return t(problem)
    if (key === 'assignee_id' && draft.security_level_id && failure(save.error).errors?.some((entry) => entry.field === key))
      return t('confirmVisibility')
    if (failure(save.error).errors?.some((entry) => entry.field === key)) return t('serverInvalid')
    return undefined
  }
  function validation(key: keyof typeof invalid) {
    const text = message(key)
    return text && <span className="field-error" role="alert">{text}</span>
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (config.isPending || config.isError || save.isPending || parentLoading || !canEdit || readingNew || denied) return
    setChecked(true)
    const first = Object.keys(invalid)[0]
    if (first) {
      if (invalid.points || invalid.original_seconds || invalid.remaining_seconds) setAdvanced(true)
      const form = event.currentTarget
      requestAnimationFrame(() => {
        const input = first === 'description' ? form.querySelector('textarea') : form.elements.namedItem(first)
        if (input instanceof HTMLElement) input.focus()
      })
      return
    }
    if (tags.error) {
      event.currentTarget.querySelector<HTMLInputElement>('#issue-labels')?.focus()
      return
    }
    if (!extra.valid) {
      const element = event.currentTarget.elements.namedItem('cf['+Object.keys(extra.errors)[0]+']')
      if (element instanceof HTMLElement) element.focus()
      return
    }
    const command = editing && changes
      ? { path: '/issues/' + editing.id, options: { method: 'PATCH' as const, body: changes, version: latest?.version } }
      : { path: '/projects/' + project.id + '/issues', options: {
        method: 'POST' as const, body: { ...createBody(typeId, baseline, draft), ...extra.body, ...tags.body,
          ...(!autoAssign && !draft.assignee_id && canAssign ? { assignee_id: null } : {}) },
      } }
    lock(true)
    save.mutate(command, {
      onError: (reason) => {
        lock(false)
        if (errorKey(reason) === 'stale') void current.refetch()
        if (failure(reason).errors?.some(({ field }) => ['points', 'original_seconds', 'remaining_seconds'].includes(field))) {
          setAdvanced(true)
        }
      },
    })
  }
  if (denied) return <Problem reason={current.error} />
  return <form ref={formRef} className="dialog-form issue-form" onSubmit={submit} noValidate onChangeCapture={markDirty}
    onKeyDownCapture={stale ? requireConfirmation : undefined}>
    {stale && editing && latest && <Conflict before={editing} now={latest} draft={draft} project={project} custom={extra.draft} tags={tags} />}
    {readingNew && <Problem reason={save.error} retry={() => void current.refetch()} />}
    <div className="issue-edit-layout">
      <div className="issue-compose">
        <div className="grid-pair issue-scope">
          <div className="field">
            <label htmlFor={prefix + '-project'}>{t('project')}</label>
            <div className="issue-picker">
              <ProjectMark project={project} size="small" />
              <select id={prefix + '-project'} className="control" disabled={!!editing || !!initial?.parent} value={project.id}
                onChange={(event) => changeProject(event.target.value, draft)}>
                {projects.items.filter((item) => item.id === project.id || hasProjectPermission(item, 'issue.create'))
                  .map((item) => <option key={item.id} value={item.id}>{item.name === item.key ? item.name : item.name + ' · ' + item.key}</option>)}
                {!projects.items.some((item) => item.id === project.id) && <option value={project.id}>{project.name}</option>}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor={prefix + '-type'}>{t('type')}</label>
            <div className="issue-picker">
              {type && <span aria-hidden><TypeIcon type={type} /></span>}
              <select id={prefix + '-type'} className="control" disabled={!!editing} name="type_id" required value={typeId}
                aria-invalid={!!message('type_id')}
                onChange={(event) => {
                  const next = project.types.find((item) => item.id === event.target.value)
                  if (isEpic(next) || isSubtask(type) !== isSubtask(next)) setParent('')
                  setTypeId(event.target.value)
                }}>
                {project.types.filter((item) => (editing || ordinaryType(item)) && (!initial?.parent || acceptsParent(item, initial.parent.type)))
                  .map((item) => <option key={item.id} value={item.id}>{label(item)}</option>)}
              </select>
            </div>
            {validation('type_id')}
          </div>
        </div>
        {!editing && !initial?.parent && <More list={projects} />}
        <div className="field issue-summary-field">
          <div className="issue-field-heading">
            <label htmlFor={prefix + '-summary'}>{t('summary')}</label>
            <span id={prefix + '-length'} className={'summary-length' + (length > 255 ? ' negative' : '')}>{length} / 255</span>
          </div>
          <input id={prefix + '-summary'} data-focus autoFocus className="control" name="summary" autoComplete="off" required
            placeholder={t('summaryExample')} value={values.summary} onChange={(event) => update('summary', event.target.value)}
            aria-describedby={prefix + '-length'} aria-invalid={!!message('summary')} />
          {validation('summary')}
        </div>
        <MarkdownEditor label={t('description')} value={values.description} rows={4} error={message('description')}
          placeholder={t('descriptionHint')} onChange={(value) => update('description', value)}
          extra={(_, range) => !stale && <FeatureGate module="AI"><Suspense fallback={null}>
            <EditorEntry projectId={project.id} value={values.description} range={range}
              restricted={!!(editing?.security_level_id || draft.security_level_id || (!editing && isSubtask(type)))}
              source={editing && { id: editing.id, version: editing.version }}
              change={(value) => update('description', value)} />
          </Suspense></FeatureGate>} />
        {!isEpic(type) && <label className="field">{t('parent_id')}
          <input className="control" name="parent_id" value={parent} onChange={(event) => setParent(event.target.value.toUpperCase())}
            autoComplete="off" placeholder={project.key + '-1'} required={isSubtask(type)}
            aria-invalid={!!message('parent_id')} />
          {parentLoading ? <span className="field-hint"><LoaderCircle className="spin" size={15} aria-label={base('loading')} /></span>
            : parentKey && parentCandidate && parentAllowed ? <span className="field-hint">{parentCandidate.summary}</span>
            : <span className="field-hint">{t(isSubtask(type) ? 'subtaskHint' : 'parentHint')}</span>}
          {!parentLoading && validation('parent_id')}
        </label>}
      </div>
      <div className="issue-options">
        <div className="field">
          <div className="issue-field-heading">
            <label htmlFor="assignee_id">{t('assignee_id')}</label>
            {canAssign && eligibleSelf && session.user.id !== values.assignee_id &&
              <button type="button" className="text-action" onClick={() => update('assignee_id', session.user.id)}>{t('assignMe')}</button>}
          </div>
          <div className="issue-picker">
            {assignee ? <Avatar name={assignee.name} id={assignee.id} size="tiny" /> : <UserRound size={16} aria-hidden />}
            <select className="control" id="assignee_id" name="assignee_id" disabled={!canAssign} value={values.assignee_id ?? (autoAssign ? 'auto' : '')}
              aria-invalid={!!message('assignee_id')}
              onChange={(event) => { setAutoAssign(event.target.value === 'auto'); update('assignee_id', event.target.value === 'auto' ? null : event.target.value || null) }}>
              {!editing && <option value="auto">{t('automaticAssignment')}</option>}
              <option value="">{t('unassigned')}</option>
              {assignable.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
              {editing?.assignee && !assignable.some(({ id }) => id === editing.assignee_id) &&
                <option value={editing.assignee.id} disabled>{editing.assignee.name}</option>}
            </select>
          </div>
          {validation('assignee_id')}
        </div>
        <div className="field">
          <label htmlFor={prefix + '-priority'}>{t('priority_id')}</label>
          <div className="issue-picker">
            {priority && <span aria-hidden><Priority priority={priority} text={false} /></span>}
            <select id={prefix + '-priority'} className="control" value={values.priority_id} required name="priority_id"
              aria-invalid={!!message('priority_id')}
              onChange={(event) => update('priority_id', event.target.value)}>
              {project.priorities.map((entry) => <option key={entry.id} value={entry.id}>{label(entry)}</option>)}
            </select>
          </div>
          {validation('priority_id')}
        </div>
        <div className="grid-pair issue-schedule">
          {(['start_date', 'due_date'] as const).map((field) => <label className="field" key={field}>{t(field)}
            <input type="date" name={field} className="control" value={values[field] ?? ''}
              onChange={(event) => update(field, event.target.value || null)} aria-invalid={!!message(field)} />
            {validation(field)}
          </label>)}
        </div>
        {canReport && <label className="field">{t('reporter_id')}
          <select className="control" value={values.reporter_id} name="reporter_id"
            aria-invalid={!!message('reporter_id')}
            onChange={(event) => update('reporter_id', event.target.value)}>
            {project.members.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
            {!project.members.some(({ id }) => id === values.reporter_id) &&
              <option value={values.reporter_id}>{editing?.reporter.name ?? session.user.name}</option>}
          </select>
          {validation('reporter_id')}
        </label>}
        <label className="check issue-blocker"><input type="checkbox" checked={values.flagged} name="flagged"
          onChange={(event) => update('flagged', event.target.checked)} />{t('flagHint')}</label>
        {isSubtask(type) && <span className="field-hint">{t('inheritedAccess')}</span>}
        {canRestrict && levels.isError && <Problem reason={levels.error} retry={() => void levels.refetch()} />}
        {canRestrict && (levels.items.length > 0 || editing?.security_level) && <>
          <label className="field">{t('security_level_id')}
            <select className="control" name="security_level_id" value={draft.security_level_id ?? ''}
              aria-invalid={!!message('security_level_id')}
              onChange={(event) => update('security_level_id',event.target.value || null)}>
              <option value="">{t('projectAccess')}</option>
              {[...levels.items].sort((a,b)=>a.name.localeCompare(b.name)).map((level)=>
                <option key={level.id} value={level.id}>{level.name}</option>)}
              {editing?.security_level && !levels.items.some(l=>l.id===editing.security_level_id) &&
                <option value={editing.security_level.id}>{editing.security_level.name}</option>}
            </select>
            {validation('security_level_id')}
          </label>
          <More list={levels} />
        </>}
        <details className="issue-advanced" open={advanced} onToggle={(event) => setAdvanced(event.currentTarget.open)}>
          <summary><Timer size={16} aria-hidden />{t('additional')}<ChevronDown size={16} aria-hidden /></summary>
          <div className="form-stack">
            <label className="field">{t('points')}
              <input className="control" name="points" inputMode="decimal" value={points}
                onChange={(event) => setPoints(event.target.value)} aria-invalid={!!message('points')} />
              {validation('points')}
            </label>
            <div className="grid-pair">
              {(['original_seconds', 'remaining_seconds'] as const).map((field) => <label className="field" key={field}>{t(field)}
                <input className="control" autoComplete="off" name={field} value={estimates[field]}
                  onChange={(event) => setEstimates({ ...estimates, [field]: event.target.value })} aria-invalid={!!message(field)} />
                {validation(field)}
              </label>)}
            </div>
            <span className="field-hint">{t('durationHint')}</span>
          </div>
        </details>
      </div>
      <div className="issue-taxonomy">
        {config.isPending && <Loading />}
        {config.isError && <Problem reason={config.error} retry={() => void config.refetch()} />}
        <TagInputs tags={tags} checked={checked} creating={!editing} />
        <FieldInputs model={extra} project={project} checked={checked} error={save.error} />
      </div>
    </div>
    {save.isError && errorKey(save.error) !== 'stale' && <Problem reason={save.error} />}
    {!canEdit && <Problem reason={{ status: 403 }} />}
    <div className="dialog-actions">
      <Cancel onClick={cancel} disabled={save.isPending} />
      {/* A live update can beat the stale mutation response. Keep confirmation
          focusable while either request settles. submit() also guards writes. */}
      <Submit busy={!stale && save.isPending} waiting={stale && (config.isPending || save.isPending)}
        disabled={config.isError || !canEdit || parentLoading || readingNew || (config.isPending ? !stale : !!changes && Object.keys(changes).length === 0)}>
        {editing ? stale ? team('reapply') : base('save') : t('newIssue')}
      </Submit>
    </div>
  </form>
}

export default function IssueForm({ initial, editing, close }: FormProps) {
  const t = useText(issueText)
  const [projectId, setProjectId] = useState(editing?.project_id ?? initial?.projectId)
  const [kept, setKept] = useState<Partial<IssueFields>>({})
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const detail = useProject(projectId)
  function changeProject(id: string, fields: IssueFields) {
    const { summary, description, start_date, due_date, points, original_seconds, remaining_seconds, flagged } = fields
    setKept({ summary, description, start_date, due_date, points, original_seconds, remaining_seconds, flagged })
    setProjectId(id)
  }
  const cancel = () => { if (dirty) setConfirm(true); else close() }
  return <>
    {/* Unmount the top dialog first so the editor can restore its opener's focus on discard. */}
    {confirm && <Dialog title={t('willClose')} size="small" onClose={() => setConfirm(false)}>
      <div className="dialog-actions">
        <button data-focus type="button" className="button plain" onClick={() => setConfirm(false)}>{t('continue')}</button>
        <button type="button" className="button danger" onClick={close}>
          <CircleAlert size={16} aria-hidden />{t('discard')}
        </button>
      </div>
    </Dialog>}
    <Dialog className="issue-editor" size="wide" busy={busy} onClose={cancel}
      title={<><SquarePen size={19} aria-hidden />{t(editing ? 'editIssue' : 'newIssue')}
        {editing && <span className="issue-key" aria-hidden>{editing.key}</span>}</>}>
      {detail.isPending && <Loading />}
      {detail.isError && <Problem reason={detail.error} retry={() => void detail.refetch()} />}
      {detail.data && <Editor key={detail.data.id} project={detail.data} editing={editing} initial={initial} kept={kept}
        changeProject={changeProject} markDirty={() => setDirty(true)} lock={setBusy} close={close} cancel={cancel} />}
    </Dialog>
  </>
}
