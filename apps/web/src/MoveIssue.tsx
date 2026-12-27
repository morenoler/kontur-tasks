import { FieldInputs, useCustomDraft } from './CustomFields'
import { ArrowRight, LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { IssueDetail, Transition } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { useIssue, useRefreshIssues, type MoveRequest } from './issue-context'
import { movesFor, needsResolution, transitionBody } from './issue-model'
import { issueText } from './issue-text'
import { StatusBadge } from './IssueParts'
import { useText } from './locale'
import { errorKey } from './organization'
import { useCatalogLabel, useProject } from './project-context'
import { teamText } from './team-text'
import { Cancel, Dialog, Problem, Submit } from './ui'
import { useCommand, usePages, useSite } from './work-context'

export default function MoveIssue({ request, close }: { request: MoveRequest; close: () => void }) {
  const { issue, targets, auto } = request
  const t = useText(issueText)
  const team = useText(teamText)
  const label = useCatalogLabel()
  const { notify } = useSite()
  const refresh = useRefreshIssues()
  const current = useIssue(issue.key)
  const latest = current.data ?? issue
  const options = usePages<Transition>('/issues/' + issue.id + '/transitions')
  const [selected, setSelected] = useState('')
  const [resolution, setResolution] = useState('')
  const [comment, setComment] = useState('')
  const [checked, setChecked] = useState(false)
  const [pendingRefresh, setPendingRefresh] = useState(false)
  const autoAttempted = useRef(false)
  const moves = movesFor(options.items, targets)
  const active = moves.find((move) => move.id === selected) ?? (moves.length === 1 ? moves[0] : undefined)
  const extra = useCustomDraft(active?.fields.custom_fields ?? [])
  const project = useProject(extra.fields.some(f=>f.kind==='USER') ? current.data?.project_id : undefined)
  const resolutions = active?.fields.resolution_id?.options ?? []
  const required = !!active && needsResolution(active)
  const validResolution = !required || resolutions.some((item) => item.id === resolution)
  const canComment = current.data?.permissions.includes('comment.shared')
  const validComment = Array.from(comment).length <= 30_000
  const stale = latest.version !== issue.version
  const save = useCommand<IssueDetail>(async (response) => {
    await refresh(response)
    notify(t('updatedStatus') + ' · ' + response.key)
    close()
  })
  const retryRefresh = async () => {
    setPendingRefresh(true)
    try { await Promise.all([current.refetch(), options.refetch(), refresh()]) }
    finally { setPendingRefresh(false) }
  }
  const busy = save.isPending || pendingRefresh
  const error = current.error ?? options.error
  const preparing = current.isPending || options.isPending
  const staleFailure = errorKey(save.error) === 'stale' && !stale
  const send = () => {
    setChecked(true)
    if (!active || !extra.valid || !validResolution || !validComment || busy || preparing || error || staleFailure) return
    const payload = transitionBody(active, resolution, canComment ? comment : '')
    save.mutate({
      path: '/issues/' + issue.id + '/transitions',
      options: {
        method: 'POST', version: latest.version,
        body: { ...payload, fields: { ...payload.fields, ...extra.body } },
      },
    }, {
      onError: (reason) => { if (errorKey(reason) === 'stale') void retryRefresh() },
    })
  }
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); send() }
  const immediate = auto && active && !extra.fields.length && !active.assign_current && moves.length === 1 && !required && !stale && !error && !save.isError
  useEffect(() => {
    if (!immediate || preparing || autoAttempted.current || current.isFetching || options.isFetching) return
    autoAttempted.current = true
    send()
  })

  if (immediate || (auto && preparing && !error)) {
    return <span className="sr-only" role="status">{t('changeStatus')} · {issue.key}</span>
  }
  return <Dialog size="small" title={t('changeStatus')} onClose={close} busy={busy}>
    <form className="dialog-form move-form" onSubmit={submit} noValidate>
      <div className="move-heading"><span className="issue-key">{issue.key}</span><strong>{latest.summary}</strong></div>
      {preparing && <Loading />}
      {error && <Problem reason={error} retry={() => void retryRefresh()} />}
      {(stale || staleFailure) && <Problem reason={{ status: 412 }} retry={staleFailure ? () => void retryRefresh() : undefined}>
        <p>{t('conflict')}</p>
        <div className="move-preview">
          <StatusBadge status={issue.status} /><ArrowRight size={14} /><StatusBadge status={latest.status} />
        </div>
      </Problem>}
      {!preparing && !error && <>
        {!moves.length && <p className="note warning">{t(targets ? 'invalidMove' : 'noTransition')}</p>}
        {moves.length > 1 && <label className="field">{t('transition')}
          <select className="control" required data-focus value={selected} aria-invalid={checked && !active}
            onChange={(event) => { setSelected(event.target.value); setResolution(''); setChecked(false) }}>
            <option value="">{t('chooseTransition')}</option>
            {moves.map((item) => <option value={item.id} key={item.id}>{label(item)} · {label(item.to_status)}</option>)}
          </select>
          {checked && !active && <span className="field-error" role="alert">{t('chooseTransition')}</span>}
        </label>}
        {active && <>
          <div className="move-preview">
            <StatusBadge status={latest.status} /><ArrowRight aria-hidden size={16} /><StatusBadge status={active.to_status} />
          </div>
          {latest.status.category === 'DONE' && active.to_status.category !== 'DONE' &&
            <p className="note">{t('resolvedCleared')}</p>}
          {active.assign_current && <p className="note">{t('assignedOnStart')}</p>}
          {latest.status.category === 'DONE' && active.to_status.category === 'DONE' &&
            <p className="note">{t('resolutionKept')}</p>}
          {required && <label className="field">{t('resolution_id')}
            <select className="control" required name="resolution_id" value={resolution} data-focus
              aria-invalid={checked && !validResolution} onChange={(event) => setResolution(event.target.value)}>
              <option value="">{t('chooseResolution')}</option>
              {resolutions.map((entry) => <option key={entry.id} value={entry.id}>{label(entry)}</option>)}
            </select>
            {checked && !validResolution && <span role="alert" className="field-error">{t('chooseResolution')}</span>}
          </label>}
          <FieldInputs model={extra} checked={checked} error={save.error} project={project.data} />
          {canComment && <label className="field">{t('transitionComment')}
            <textarea className="control" rows={3} value={comment} placeholder={t('optional')}
              onChange={(event) => setComment(event.target.value)} />
            {checked && !validComment && <span role="alert" className="field-error">{t('commentInvalid')}</span>}
          </label>}
        </>}
      </>}
      {save.isError && errorKey(save.error) !== 'stale' && <Problem reason={save.error} />}
      <div className="dialog-actions">
        {pendingRefresh && <LoaderCircle aria-hidden size={16} className="spin" />}
        <Cancel onClick={close} disabled={busy} />
        {moves.length > 0 && !error && <Submit busy={busy} disabled={preparing || staleFailure}>
          {stale ? team('reapply') : t('changeStatus')}
        </Submit>}
      </div>
    </form>
  </Dialog>
}
