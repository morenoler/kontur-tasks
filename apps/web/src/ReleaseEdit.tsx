import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import type { Release, ReleaseDetail } from '../../../packages/contracts/src/releases.js'
import { failure } from './identity'
import { useText } from './locale'
import { DayStamp } from './DayStamp'
import {
  compareRelease,
  releaseBody,
  releaseDraft,
  type ReleaseDraft,
  type ReleaseField,
} from './release-fields'
import { releaseText } from './release-text'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useSite } from './work-context'

const labels = {
  name: 'name',
  description: 'description',
  start_date: 'start',
  target_date: 'target',
} as const

function Value({ field, value }: { field: ReleaseField; value: string }) {
  const t = useText(releaseText)
  if (!value) return <span className="muted">{t('emptyField')}</span>
  if (field === 'target_date' || field === 'start_date') return <DayStamp day={value} />
  return <span className="release-description">{value}</span>
}
function focusReview(element: HTMLElement | null) {
  element?.focus()
}
function Review({
  base,
  draft,
  latest,
  resolve,
}: {
  base: Release
  draft: ReleaseDraft
  latest: Release
  resolve: (draft: ReleaseDraft) => void
}) {
  const t = useText(releaseText)
  const { before, mine, remote, combined, incoming, conflicts } = compareRelease(base, draft, latest)
  const [choice, choose] = useState<Partial<Record<ReleaseField, 'mine' | 'server'>>>({})
  return (
    <section className="release-edits" ref={focusReview} tabIndex={-1} aria-label={t('releaseChanges')}>
      <strong>
        {t('releaseChanges')} · v{base.version} → v{latest.version}
      </strong>
      {!incoming.length ? (
        <span>{t('unchanged')}</span>
      ) : (
        <span>{t(conflicts.length ? 'chooseValues' : 'keptFields')}</span>
      )}
      {incoming.map((field) =>
        conflicts.includes(field) ? (
          <fieldset key={field}>
            <legend>{t(labels[field])}</legend>
            <div className="small">
              {t('original')} · <Value field={field} value={before[field]} />
            </div>
            {(['mine', 'server'] as const).map((side) => (
              <label key={side}>
                <input
                  type="radio"
                  name={field}
                  value={side}
                  checked={choice[field] === side}
                  onChange={() => choose({ ...choice, [field]: side })}
                />
                <span>
                  <b>{t(side)}</b>{' '}
                  <Value field={field} value={side === 'server' ? remote[field] : mine[field]} />
                </span>
              </label>
            ))}
          </fieldset>
        ) : (
          <div key={field}>
            <b>{t(labels[field])}</b> · <Value field={field} value={before[field]} /> →{' '}
            <Value field={field} value={remote[field]} />
          </div>
        ),
      )}
      <button
        className="button"
        type="button"
        disabled={conflicts.some((field) => !choice[field])}
        onClick={() => {
          const next = { ...combined }
          for (const field of conflicts) if (choice[field] === 'server') next[field] = remote[field]
          resolve(next)
        }}
      >
        {t('updateForm')}
      </button>
    </section>
  )
}

export function EditForm({
  project,
  release,
  close,
  saved,
}: {
  project: string
  release?: Release
  close: () => void
  saved: (id?: string) => Promise<void>
}) {
  const t = useText(releaseText)
  const { api } = useSite()
  const [base, update] = useState(release)
  const [draft, setDraft] = useState(() => releaseDraft(release))
  const field = (key: ReleaseField) => (e: { target: { value: string } }) =>
    setDraft({ ...draft, [key]: e.target.value })
  const { name, description, start_date: start, target_date: target } = draft
  const save = useCommand<Release>((r) => saved(r.id))
  const review = useMutation({
    gcTime: 0,
    mutationFn: async (id: string) =>
      (await api.request<ReleaseDetail>('/releases/' + id + '?limit=1')).release,
  })
  const fresh = review.data
  const stale = base && failure(save.error).status === 412
  const status = failure(review.error ?? save.error).status
  const denied = status === 403 || status === 404
  const locked = !!fresh && (fresh.state !== 'PLANNED' || !!fresh.archived_at || !!fresh.merged_into_id)
  const body = releaseBody(draft, base)
  const invalid = !!start && !!target && target < start
  const disabled = !!stale || denied || save.isPending || !name.trim() || invalid || !Object.keys(body).length
  const readOnly = save.isPending || !!stale
  return (
    <Dialog title={t(release ? 'edit' : 'create')} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form"
        onKeyDownCapture={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (disabled) return
          save.mutate({
            path: base ? '/releases/' + base.id : '/projects/' + project + '/releases',
            options: {
              method: base ? 'PATCH' : 'POST',
              version: base?.version,
              body,
            },
          })
        }}
      >
        {!denied && (
          <>
            <label className="field">
              {t('name')}
              <input
                className="control"
                data-focus
                required
                readOnly={readOnly}
                value={name}
                maxLength={120}
                onChange={field('name')}
              />
            </label>
            <label className="field">
              {t('description')}
              <textarea
                className="control"
                rows={4}
                readOnly={readOnly}
                value={description}
                maxLength={4000}
                onChange={field('description')}
              />
            </label>
            <div className="release-dates">
              <label className="field">
                {t('start')}
                <input
                  className="control"
                  type="date"
                  readOnly={readOnly}
                  max={target || undefined}
                  value={start}
                  onChange={field('start_date')}
                />
              </label>
              <label className="field">
                {t('target')}
                <input
                  className="control"
                  type="date"
                  readOnly={readOnly}
                  aria-invalid={invalid}
                  min={start || undefined}
                  value={target}
                  onChange={field('target_date')}
                />
              </label>
            </div>
            {invalid && (
              <p className="note error" role="alert">
                {t('dateOrder')}
              </p>
            )}
          </>
        )}
        {stale && base ? (
          review.isError ? (
            <Problem reason={review.error} retry={() => review.mutate(base.id)} />
          ) : locked ? (
            <p role="alert" className="release-stale">
              {t('noLongerPlanned')}
            </p>
          ) : fresh ? (
            <Review
              base={base}
              draft={draft}
              latest={fresh}
              resolve={(next) => {
                update(fresh)
                setDraft(next)
                review.reset()
                save.reset()
              }}
            />
          ) : (
            <div className="release-stale" role="alert">
              {t('conflict')}
              <button
                type="button"
                className="button"
                disabled={review.isPending}
                onClick={() => review.mutate(base.id)}
              >
                {t('linkDetails')}
              </button>
            </div>
          )
        ) : save.isError ? (
          <Problem reason={save.error} />
        ) : (
          base &&
          base.version !== release?.version && (
            <p role="status" className="small">
              {t(Object.keys(body).length ? 'checkForm' : 'sameFields')}
            </p>
          )
        )}
        <div className="dialog-actions">
          <Cancel disabled={save.isPending} onClick={close} />
          <Submit busy={save.isPending} disabled={disabled}>
            {t('save')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
