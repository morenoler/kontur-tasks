import {ordinaryType} from '../../../packages/contracts/src/ops-options.js'
import { ArrowRight, Repeat2 } from 'lucide-react'
import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { IssueDetail, IssueType, ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { ConvertInput, ConvertPreview, ConvertOptions } from '../../../packages/contracts/src/issues.js'
import { useIssue } from './issue-context'
import { useCatalogLabel } from './project-context'
import { useDebounced, useSite, useCommand, useRefreshAccess, useInvalidate } from './work-context'
import { useText } from './locale'
import { convertText } from './convert-text'
import { issueText } from './issue-text'
import { allowedParent, isEpic, isSubtask, validKey } from './issue-model'
import { FieldInputs, useCustomDraft } from './CustomFields'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { failure } from './identity'
import { Loading } from './frame'

type Props = { issue: IssueDetail; project: ProjectDetail }
type Choice = Props & { type: IssueType; select: (type: IssueType) => void; close: () => void }
type Review = { plan: ConvertPreview; input: ConvertInput; parent?: string }
function Form({ issue, project, type, select, close }: Choice) {
  const t = useText(convertText),
    task = useText(issueText)
  const label = useCatalogLabel()
  const { api, key, notify } = useSite()
  const refresh = useRefreshAccess(),
    invalidate = useInvalidate()
  const path = '/issues/' + issue.id + '/convert'
  const options = path + '/options?type_id=' + type.id
  const info = useQuery({
    queryKey: [...key, options, issue.version],
    queryFn: ({ signal }) => api.request<ConvertOptions>(options, { signal }),
    retry: false,
  })
  const extra = useCustomDraft(info.data?.fields ?? [])
  const [parent, setParent] = useState(type.level === issue.type.level ? (issue.parent?.key ?? '') : '')
  const parentKey = isEpic(type) ? '' : parent.trim().toUpperCase()
  const lookup = useDebounced(parentKey, 260)
  const found = useIssue(lookup, !!lookup && parentKey === lookup && validKey(lookup))
  const valid = found.data && parentKey === lookup && allowedParent({ ...issue, type }, found.data)
  const loading = !!parentKey && validKey(parentKey) && (lookup !== parentKey || found.isFetching)
  const [picked, setPicked] = useState('')
  const statuses = info.data?.statuses ?? []
  const status = statuses.length === 1 ? statuses[0] : statuses.find((s) => s.id === picked)
  const [selected, setSelected] = useState(issue.assignee_id ?? '')
  const [checked, setChecked] = useState(false)
  const [review, setReview] = useState<Review>()
  const [changed, setChanged] = useState(false)
  const [placement, setPlacement] = useState<ConvertInput['sprint_placement']>()
  const pendingPlacement = !!review?.plan.sprint_actions.length && !placement
  const canAssign = issue.permissions.includes('issue.assign')
  const eligible = project.members.filter((m) => m.assignable)
  const assignee =
    eligible.find((m) => m.id === selected) ?? (selected === issue.assignee_id ? issue.assignee : null)
  const preview = useMutation({
    mutationFn: (input: ConvertInput) =>
      api.request<ConvertPreview>(path + '/preview', { method: 'POST', body: input }),
  })
  const save = useCommand<IssueDetail>(async (result) => {
    close()
    notify(t('done') + ' · ' + result.key)
    await refresh()
  })
  const busy = preview.isPending || save.isPending
  const parentError = parentKey
    ? !valid && !loading
      ? 'parentInvalid'
      : null
    : isSubtask(type)
      ? 'parentRequired'
      : null
  const stale = !!review && review.plan.issue_version !== issue.version
  const error = info.error ?? preview.error ?? save.error
  const invalid = failure(error).errors?.[0]?.code
  const blocked =
    invalid === 'INCOMPATIBLE_CHILDREN'
      ? 'invalidChildren'
      : invalid === 'NO_EQUIVALENT_STATUS'
        ? 'invalidStatus'
        : invalid === 'NOT_ASSIGNABLE'
          ? 'invalidAssignee'
          : null
  function back() {
    setReview(undefined)
    preview.reset()
    save.reset()
    if (stale) setChanged(true)
  }
  function submit() {
    if (busy) return
    if (review) {
      if (stale || pendingPlacement) return
      save.mutate(
        {
          path,
          options: {
            method: 'POST',
            body: { ...review.input, confirmation: review.plan.confirmation, sprint_placement: placement },
            version: review.plan.issue_version,
          },
        },
        {
          onError: async (err) => {
            if ([409, 412].includes(failure(err).status ?? 0)) {
              await invalidate('/issues/', '/projects/')
              setChanged(true)
              setReview(undefined)
              save.reset()
            }
          },
        },
      )
      return
    }
    setChecked(true)
    if (!status || parentError || loading || !extra.valid || !info.data || info.isFetching || info.isError)
      return
    const assigned = selected || null
    const input: ConvertInput = {
      type_id: type.id,
      status_id: status.id,
      parent_id: valid ? found.data!.id : null,
      fields: {
        ...extra.body,
        ...(canAssign && assigned !== issue.assignee_id ? { assignee_id: assigned } : {}),
      },
    }
    preview.mutate(input, {
      onSuccess: (plan) => {
        setChanged(false)
        setPlacement(undefined)
        setReview({ plan, input, parent: valid ? parentKey + ' · ' + found.data!.summary : undefined })
      },
    })
  }
  return (
    <Dialog title={t('title')} busy={busy} onClose={close}>
      <form
        className="dialog-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
        onKeyDownCapture={review ? requireConfirmation : undefined}
      >
        <div>
          <strong>{issue.key}</strong> · {issue.summary}
        </div>
        {review ? (
          <section className="form-stack" aria-label={t('preview')}>
            <div className="person">
              <strong>{label(issue.type)}</strong>
              <ArrowRight size={16} aria-hidden />
              <strong>{label(type)}</strong>
            </div>
            <dl className="profile-data">
              <dt>{t('status')}</dt>
              <dd>{status && label(status)}</dd>
              <dt>{task('parent_id')}</dt>
              <dd>{review.parent ?? t('standard')}</dd>
              <dt>{task('assignee_id')}</dt>
              <dd>{assignee?.name ?? task('unassigned')}</dd>
            </dl>
            <span className="muted small">{t('intro')}</span>
            {review.plan.changes_security ? (
              <div className="note" role="alert">
                {t('visibility')}
              </div>
            ) : (
              <span className="small">{t('preserved')}</span>
            )}
            {issue.parent_id && issue.parent_id !== review.input.parent_id && (
              <span className="small">{t('detached')}</span>
            )}
            {!!review.plan.sprint_actions.length && (
              <div className="form-stack bordered" role="group" aria-label={t('placement')}>
                <strong>{t('placement')}</strong>
                {review.plan.sprint_actions.map((action) => (
                  <label key={action} className="check">
                    <input
                      type="radio"
                      name="sprint"
                      checked={placement === action}
                      onChange={() => setPlacement(action)}
                    />
                    {t(action)}
                  </label>
                ))}
              </div>
            )}
            {!!review.plan.hidden_fields.length && (
              <div className="note">
                {t('hidden')}
                <ul>
                  {review.plan.hidden_fields.map((name, i) => (
                    <li key={i}>{name}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        ) : (
          <>
            <label className="field">
              {t('type')}
              <select
                aria-label={t('type')}
                className="control"
                disabled={busy}
                value={type.id}
                onChange={(e) => select(project.types.find((item) => item.id === e.target.value)!)}
              >
                {project.types
                  .filter((item) => ordinaryType(item) && item.id !== issue.type.id)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {label(item)}
                    </option>
                  ))}
              </select>
            </label>
            {info.isPending ? (
              <Loading />
            ) : (
              info.data && (
                <>
                  {!isEpic(type) && (
                    <label className="field">
                      {t('parent')}
                      <input
                        className="control"
                        value={parent}
                        disabled={busy}
                        aria-label={t('parent')}
                        required={isSubtask(type)}
                        aria-invalid={checked && !!parentError}
                        onChange={(e) => setParent(e.target.value)}
                        autoComplete="off"
                      />
                      <span className="field-hint">
                        {isSubtask(type) ? task('inheritedAccess') : task('parentHint')}
                      </span>
                      {checked && parentError && (
                        <span className="field-error" role="alert">
                          {task(parentError)}
                        </span>
                      )}
                      {valid && <span className="small">{found.data?.summary}</span>}
                    </label>
                  )}
                  <label className="field">
                    {t('status')}
                    <select
                      className="control"
                      value={status?.id ?? ''}
                      onChange={(e) => setPicked(e.target.value)}
                      disabled={busy || statuses.length === 1}
                    >
                      {statuses.length > 1 && <option value="">{t('choose')}</option>}
                      {statuses.map((s) => (
                        <option key={s.id} value={s.id}>
                          {label(s)}
                        </option>
                      ))}
                    </select>
                    {checked && !status && (
                      <span className="field-error" role="alert">
                        {t('missingStatus')}
                      </span>
                    )}
                  </label>
                  {canAssign && (
                    <label className="field">
                      {task('assignee_id')}
                      <select
                        className="control"
                        disabled={busy}
                        value={selected}
                        onChange={(e) => setSelected(e.target.value)}
                      >
                        <option value="">{task('unassigned')}</option>
                        {issue.assignee && !eligible.some((m) => m.id === issue.assignee_id) && (
                          <option disabled value={issue.assignee.id}>
                            {issue.assignee.name}
                          </option>
                        )}
                        {eligible.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <FieldInputs model={extra} project={project} checked={checked} error={error} />
                </>
              )
            )}
          </>
        )}
        {(stale || changed) && (
          <div role="alert" className="note error">
            {t('changed')}
          </div>
        )}
        {error &&
          (blocked ? (
            <div className="note error" role="alert">
              {t(blocked)}
            </div>
          ) : (
            <Problem reason={error} retry={info.isError ? () => void info.refetch() : undefined} />
          ))}
        <div className="dialog-actions">
          {review ? (
            <button type="button" className="button" disabled={busy} onClick={back}>
              {t('back')}
            </button>
          ) : (
            <Cancel onClick={close} disabled={busy} />
          )}
          <Submit
            disabled={stale || pendingPlacement || (!review && (info.isFetching || info.isError || loading))}
            busy={busy}
          >
            {t(review ? 'confirm' : 'check')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export function ConvertIssue({ issue, project }: Props) {
  const t = useText(convertText)
  const [type, select] = useState<IssueType>()
  if (!ordinaryType(issue.type)) return null
  const options = project.types.filter(ordinaryType)
  const first =
    options.find((item) => item.level === issue.type.level && item.id !== issue.type.id) ??
    options.find((item) => item.level === 0 && item.id !== issue.type.id) ??
    options.find((item) => item.id !== issue.type.id)
  if (!first) return null
  return (
    <>
      <button
        type="button"
        className="icon-button"
        title={t('change')}
        aria-label={t('change')}
        onClick={() => select(first)}
      >
        <Repeat2 size={16} aria-hidden />
      </button>
      {type && (
        <Form
          issue={issue}
          project={project}
          type={type}
          select={select}
          close={() => select(undefined)}
          key={type.id}
        />
      )}
    </>
  )
}
