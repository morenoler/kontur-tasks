import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Release, ReleaseReadiness, ReleaseSnapshot } from '../../../packages/contracts/src/releases.js'
import { Merge } from './ReleaseMerge'
import { Target, useTargets } from './ReleaseTarget'
import { Loading } from './frame'
import { failure } from './identity'
import { useLocale, useText } from './locale'
import { releaseText } from './release-text'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useSite } from './work-context'

export type Editor =
  | { action: 'create' }
  | { action: 'edit' | 'merge' | 'delete' | 'archive' | 'restore' | 'publish'; release: Release }
interface FormProps {
  project: string
  close: () => void
  saved: (id?: string) => Promise<void>
}
type Existing = FormProps & { release: Release }
function EditForm({ project, release, close, saved }: FormProps & { release?: Release }) {
  const t = useText(releaseText)
  const [name, setName] = useState(release?.name ?? '')
  const [description, describe] = useState(release?.description ?? '')
  const [start, begin] = useState(release?.start_date ?? '')
  const [target, end] = useState(release?.target_date ?? '')
  const save = useCommand<Release>((r) => saved(r.id))
  return (
    <Dialog title={t(release ? 'edit' : 'create')} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form"
        onKeyDownCapture={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim())
            save.mutate({
              path: release ? '/releases/' + release.id : '/projects/' + project + '/releases',
              options: {
                method: release ? 'PATCH' : 'POST',
                version: release?.version,
                body: {
                  name: name.trim(),
                  description,
                  start_date: start || null,
                  target_date: target || null,
                },
              },
            })
        }}
      >
        <label className="field">
          {t('name')}
          <input
            className="control"
            data-focus
            required
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          {t('description')}
          <textarea
            className="control"
            rows={4}
            maxLength={4000}
            value={description}
            onChange={(e) => describe(e.target.value)}
          />
        </label>
        <div className="release-dates">
          <label className="field">
            {t('start')}
            <input
              className="control"
              type="date"
              max={target || undefined}
              value={start}
              onChange={(e) => begin(e.target.value)}
            />
          </label>
          <label className="field">
            {t('target')}
            <input
              className="control"
              type="date"
              min={start || undefined}
              value={target}
              onChange={(e) => end(e.target.value)}
            />
          </label>
        </div>
        {save.isError && <Problem reason={save.error} />}
        <div className="dialog-actions">
          <Cancel disabled={save.isPending} onClick={close} />
          <Submit busy={save.isPending} disabled={!name.trim()}>
            {t('save')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
function ActionForm({
  release,
  action,
  close,
  saved,
}: Existing & { action: 'delete' | 'archive' | 'restore' }) {
  const t = useText(releaseText)
  const save = useCommand(() => saved())
  const hints = {
    archive: 'archiveHint',
    restore: 'restoreHint',
    delete: 'deleteHint',
  } as const
  return (
    <Dialog title={t(action) + ' · ' + release.name} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form"
        onKeyDownCapture={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (save.isPending) return
          const path = '/releases/' + release.id
          const version = release.version
          if (action === 'delete') save.mutate({ path, options: { version, method: 'DELETE' } })
          else
            save.mutate({
              path: path + '/' + action,
              options: {
                version,
                method: 'POST',
                body: {},
              },
            })
        }}
      >
        <p>{t(hints[action])}</p>
        {save.isError && <Problem reason={save.error} />}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} danger={action === 'delete'}>
            {t('confirm')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

function PublishImpact({ data, move, checked }: { data: ReleaseReadiness; move: boolean; checked: number }) {
  const t = useText(releaseText)
  const format = new Intl.NumberFormat(useLocale().locale).format
  const count = data.open.length
  const kept = move ? 0 : count
  return (
    <section aria-label={t('publishImpact')} className="publish-impact" aria-live="polite">
      <strong>
        {t('inSnapshot')} · {format(data.counts.DONE + kept)}
      </strong>
      <span>
        {t('moved')} · {format(count - kept)}
      </span>
      <span>
        {t('kept')} · {format(kept)}
      </span>
      {!!data.warnings.length && (
        <span>
          {t('warnings')} · {format(checked)} {t('of')} {format(data.warnings.length)}
        </span>
      )}
    </section>
  )
}

function Publish({ project, release, close, saved }: Existing) {
  const { key, api } = useSite()
  const t = useText(releaseText)
  const url = '/releases/' + release.id
  // Only a deliberate recalculation replaces the reviewed version. In
  // particular, an update signal may refresh the page behind this dialog.
  const preview = useQuery({
    queryKey: [...key, 'release-preview', release.id],
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) => api.request<ReleaseReadiness>(url + '/readiness', { signal }),
  })
  const [target, choose] = useState<Release | null>(null)
  const [policy, setPolicy] = useState('MOVE')
  const [reason, explain] = useState('')
  const [checked, acknowledge] = useState<string[]>([])
  const save = useCommand<ReleaseSnapshot>((r) => saved(r.release.id))
  const status = save.isError ? failure(save.error).status : undefined
  const stale = status === 409 || status === 412
  const denied = status === 403 || status === 404
  // An unsuccessful refetch still has data from the last successful query.
  // That token cannot justify enabling a new confirmation.
  const data = preview.isSuccess && !preview.isFetching && !denied && !stale ? preview.data : undefined
  const hasOpen = !!data?.open.length
  const move = hasOpen && policy === 'MOVE'
  const targets = useTargets(project, move)
  const [refreshing, refresh] = useState(false)
  const targetMissing = move && target && targets.isSuccess && !targets.items.some((r) => r.id === target.id)
  const empty = move && data?.counts.DONE === 0
  const disabled =
    refreshing ||
    save.isPending ||
    !data?.preview_token ||
    empty ||
    preview.isFetching ||
    data.progress === null ||
    data.warnings.length !== checked.length ||
    (hasOpen && (move ? !target || !!targetMissing || targets.isError : !reason.trim()))
  async function reload() {
    if (refreshing || save.isPending) return
    refresh(true)
    save.reset()
    acknowledge([])
    try {
      const [current, list] = await Promise.all([
        preview.refetch(),
        target && policy === 'MOVE' ? targets.refetch() : undefined,
      ])
      if (target && current.isSuccess && list?.isSuccess) {
        const fresh = list.data.pages.flatMap((p) => p.data).find((r) => r.id === target.id)
        if (fresh) choose(fresh)
      }
    } finally {
      refresh(false)
    }
  }
  return (
    <Dialog
      title={t('publish') + ' · ' + (data?.release.name ?? release.name)}
      busy={save.isPending}
      onClose={close}
    >
      <form
        className="dialog-form"
        onKeyDownCapture={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (!data || disabled) return
          save.mutate({
            path: url + '/publish',
            options: {
              method: 'POST',
              version: data.release.version,
              body: {
                preview_token: data.preview_token,
                acknowledged_ids: checked,
                open_policy: move ? 'MOVE' : 'KEEP',
                ...(move
                  ? { target_id: target?.id, target_version: target?.version }
                  : hasOpen
                    ? { reason: reason.trim() }
                    : {}),
              },
            },
          })
        }}
      >
        <p>{t('publishHint')}</p>
        {stale || denied ? null : preview.isError ? (
          <Problem reason={preview.error} retry={reload} />
        ) : refreshing || !data ? (
          <Loading />
        ) : !data.preview_token || data.progress === null ? (
          <p role="alert">{t('readOnly')}</p>
        ) : (
          <>
            <PublishImpact data={data} move={move} checked={checked.length} />
            {hasOpen && (
              <>
                <label className="field">
                  {t('handling')}
                  <select
                    disabled={save.isPending}
                    value={policy}
                    className="control"
                    onChange={(e) => setPolicy(e.target.value)}
                  >
                    <option value="MOVE">{t('MOVE')}</option>
                    <option value="KEEP">{t('KEEP')}</option>
                  </select>
                </label>
                {move ? (
                  <Target
                    list={targets}
                    id={release.id}
                    value={target}
                    change={choose}
                    disabled={save.isPending}
                  />
                ) : (
                  <label className="field">
                    {t('reason')}
                    <textarea
                      className="control"
                      required
                      disabled={save.isPending}
                      maxLength={1000}
                      value={reason}
                      onChange={(e) => explain(e.target.value)}
                    />
                  </label>
                )}
                {targetMissing && <p role="alert">{t('targetMissing')}</p>}
                {empty && <p role="alert">{t('emptyMove')}</p>}
              </>
            )}
            {data.development?.incomplete && <p className="note warning">{t('incomplete')}</p>}
            {!!data.warnings.length && (
              <fieldset disabled={save.isPending} className="release-checks">
                <legend>{t('warnings')}</legend>
                {data.warnings.map((w, index) => {
                  const issue =
                    (w.kind === 'SUBTASK' ? data.subtasks : data.open).find((i) => i.id === w.issue_id) ??
                    data.development?.issues.find((i) => i.id === w.issue_id)
                  return (
                    <label key={w.id}>
                      <input
                        type="checkbox"
                        checked={checked.includes(w.id)}
                        onChange={(e) =>
                          acknowledge(
                            e.target.checked ? [...checked, w.id] : checked.filter((id) => id !== w.id),
                          )
                        }
                      />
                      <span>
                        {t(w.kind)} ·{' '}
                        {issue ? (
                          <>
                            <strong>{issue.key}</strong> {issue.summary}
                          </>
                        ) : (
                          '#' + (index + 1)
                        )}
                      </span>
                    </label>
                  )
                })}
              </fieldset>
            )}
          </>
        )}
        {stale ? (
          <div role="alert" className="release-stale">
            {t('stale')}
            <button className="button" type="button" onClick={reload}>
              {t('reload')}
            </button>
          </div>
        ) : (
          save.isError && <Problem reason={save.error} />
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={disabled}>
            {t('confirmPublish')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export function ReleaseForms({ editor, ...props }: FormProps & { editor: Editor }) {
  if (editor.action === 'create') return <EditForm {...props} />
  if (editor.action === 'edit') return <EditForm {...props} release={editor.release} />
  if (editor.action === 'publish') return <Publish {...props} release={editor.release} />
  if (editor.action === 'merge') return <Merge {...props} release={editor.release} />
  return <ActionForm {...props} release={editor.release} action={editor.action} />
}
