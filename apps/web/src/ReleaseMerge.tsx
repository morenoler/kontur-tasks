import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import type { Release, ReleaseMergeReview } from '../../../packages/contracts/src/releases.js'
import { Loading } from './frame'
import { failure } from './identity'
import { useLocale, useText } from './locale'
import { releaseText } from './release-text'
import { Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, usePages, useSite } from './work-context'

export function Target({
  project,
  id,
  value,
  change,
  disabled,
}: {
  project: string
  id: string
  value: Release | null
  disabled?: boolean
  change: (r: Release | null) => void
}) {
  const t = useText(releaseText)
  const list = usePages<Release>('/projects/' + project + '/releases?state=PLANNED&limit=100')
  const choices = list.items.filter((r) => r.id !== id)
  return (
    <>
      <label className="field">
        {t('selectTarget')}
        <select
          className="control"
          value={value?.id ?? ''}
          disabled={disabled}
          required
          onChange={(e) => change(choices.find((r) => r.id === e.target.value) ?? null)}
        >
          <option value="">{t('choose')}</option>
          {choices.map((r) => (
            <option value={r.id} key={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      {list.isSuccess && !choices.length && !list.hasNextPage && (
        <p className="small muted">{t('missingTarget')}</p>
      )}
      {list.isError && <Problem reason={list.error} retry={() => void list.refetch()} />}
      <More list={list} />
    </>
  )
}

function MergeImpact({ data }: { data: ReleaseMergeReview }) {
  const t = useText(releaseText)
  const format = new Intl.NumberFormat(useLocale().locale).format
  return (
    <section className="merge-impact" aria-label={t('mergeImpact')}>
      <p className="merge-direction">
        <strong>
          {data.source.name} <small>v{data.source.version}</small>
        </strong>
        <span aria-hidden>→</span>
        <span className="sr-only">{t('selectTarget')}</span>
        <strong>
          {data.target.name} <small>v{data.target.version}</small>
        </strong>
      </p>
      <p>
        <b>
          {t('changedIssues')} · {format(data.issue_count)}
        </b>
      </p>
      <div className="merge-totals">
        <span>
          {t('newLinks')} · {format(data.fix.added + data.affects.added)}
        </span>
        <span>
          {t('matchedLinks')} · {format(data.fix.duplicates + data.affects.duplicates)}
        </span>
      </div>
      <table>
        <thead>
          <tr>
            <th scope="col">{t('linkRole')}</th>
            <th scope="col">{t('added')}</th>
            <th scope="col">{t('duplicates')}</th>
          </tr>
        </thead>
        <tbody>
          {(['fix', 'affects'] as const).map((role) => (
            <tr key={role}>
              <th scope="row">{t(role)}</th>
              <td>{format(data[role].added)}</td>
              <td>{format(data[role].duplicates)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

export function Merge({
  project,
  release,
  close,
  saved,
}: {
  project: string
  release: Release
  close: () => void
  saved: (id?: string) => Promise<void>
}) {
  const { api } = useSite()
  const t = useText(releaseText)
  const path = '/releases/' + release.id + '/merge'
  const [target, choose] = useState<Release | null>(null)
  // A background refresh must never replace the revisions the user reviewed.
  const preview = useMutation({
    gcTime: 0,
    mutationFn: (target_id: string) =>
      api.request<ReleaseMergeReview>(path + '/preview', { method: 'POST', body: { target_id } }),
  })
  const save = useCommand<Release>((r) => saved(r.id))
  const status = save.isError ? failure(save.error).status : undefined
  const stale = status === 409 || status === 412
  const data =
    !stale && status !== 403 && status !== 404 && preview.data?.target.id === target?.id
      ? preview.data
      : undefined
  function review(value: Release | null) {
    choose(value)
    save.reset()
    preview.reset()
    if (value) preview.mutate(value.id)
  }
  return (
    <Dialog
      title={t('merge') + ' · ' + (data?.source.name ?? release.name)}
      busy={save.isPending}
      onClose={close}
    >
      <form
        className="dialog-form"
        onKeyDownCapture={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (!data || save.isPending) return
          save.mutate({
            path,
            options: {
              method: 'POST',
              version: data.source.version,
              body: { target_id: data.target.id, target_version: data.target.version },
            },
          })
        }}
      >
        <p>{t('mergeHint')}</p>
        <Target project={project} id={release.id} value={target} change={review} disabled={save.isPending} />
        <div aria-live="polite" aria-atomic="true">
          {preview.isPending && <Loading />}
          {data && <MergeImpact data={data} />}
        </div>
        {preview.isError && <Problem reason={preview.error} retry={() => review(target)} />}
        {stale ? (
          <div role="alert" className="release-stale">
            {t('stale')}
            <button type="button" className="button" onClick={() => review(target)}>
              {t('reload')}
            </button>
          </div>
        ) : (
          save.isError && <Problem reason={save.error} />
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!data}>
            {t('confirmMerge')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
