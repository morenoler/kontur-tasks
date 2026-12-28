import { Package } from 'lucide-react'
import { useState } from 'react'
import type { IssueDetail } from '../../../packages/contracts/src/types.js'
import type { Release } from '../../../packages/contracts/src/releases.js'
import { failure } from './identity'
import { useHideCachedData } from './query-access'
import { useIssue, useRefreshIssues } from './issue-context'
import { useLocale, useText } from './locale'
import { applyLinks, canChangeLink, changedLinks, reviewLinks, roles } from './release-draft'
import { releaseText } from './release-text'
import { Cancel, Dialog, More, Problem, Submit } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import './styles/releases.css'

function focusReview(node: HTMLDivElement | null) {
  node?.focus()
}

function Picker({ issue, close }: { issue: IssueDetail; close: () => void }) {
  const t = useText(releaseText)
  const format = new Intl.NumberFormat(useLocale().locale).format
  const { notify } = useSite()
  const [initial, setInitial] = useState(issue)
  const [choice, setChoice] = useState(initial.releases)
  const [incoming, reviewed] = useState<ReturnType<typeof changedLinks>>()
  const [loading, setLoading] = useState(false)
  const available = usePages<Release>('/projects/' + issue.project_id + '/releases?limit=100')
  const { known: options, changes, blocked, allowed } = reviewLinks(initial.releases, choice, available.items)
  const refresh = useRefreshIssues()
  const latest = useIssue(issue.key, false)
  const invalidate = useInvalidate()
  const save = useCommand<IssueDetail>(async (updated) => {
    await refresh(updated)
    await invalidate('/releases/', '/projects/')
    close()
    notify(t('changed'))
  })
  const { status, errors } = failure(save.error)
  const stale =
    status === 409 ||
    status === 412 ||
    errors?.some((e) => e.field === 'releases' && e.code === 'UNAVAILABLE') ||
    initial.version !== issue.version
  const denied = useHideCachedData(available) || status === 403 || status === 404
  const disabled =
    denied ||
    !changes.length ||
    !!blocked.length ||
    !!stale ||
    loading ||
    save.isPending ||
    available.isError ||
    latest.isError
  async function reload() {
    if (loading || save.isPending) return
    setLoading(true)
    try {
      const [next, catalog] = await Promise.all([latest.refetch(), available.refetch()])
      if (
        !next.isSuccess ||
        !catalog.isSuccess ||
        next.data.id !== issue.id ||
        next.data.project_id !== issue.project_id
      )
        return
      reviewed(changedLinks(initial.releases, next.data.releases))
      setInitial(next.data)
      setChoice(applyLinks(next.data.releases, changes))
      save.reset()
    } finally {
      setLoading(false)
    }
  }
  return (
    <Dialog title={t('editLinks') + ' · ' + issue.key} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (disabled) return
          save.mutate({
            path: '/issues/' + issue.id + '/releases',
            options: {
              method: 'PUT',
              version: initial.version,
              body: { fix_ids: choice.fix.map((x) => x.id), affects_ids: choice.affects.map((x) => x.id) },
            },
          })
        }}
      >
        {available.isError && <Problem reason={available.error} retry={() => void available.refetch()} />}
        {!denied && (
          <>
            {incoming !== undefined && !stale && (
              <div className="release-reconciled">
                <div ref={focusReview} role="status" tabIndex={-1}>
                  <strong>{t('reviewedLinks')}</strong>
                  <span>
                    {t('theirLinks')} · {format(incoming.length)}
                  </span>
                  <span>
                    {t('myLinks')} · {format(changes.length)}
                  </span>
                  <small>{t(changes.length ? 'checkLinks' : 'sameLinks')}</small>
                </div>
                {!!(incoming.length + changes.length) && (
                  <details>
                    <summary>{t('linkDetails')}</summary>
                    {(
                      [
                        ['theirLinks', incoming],
                        ['myLinks', changes],
                      ] as const
                    ).map(
                      ([title, items]) =>
                        !!items.length && (
                          <div key={title}>
                            <strong>
                              {t(title)} · {format(items.length)}
                            </strong>
                            <ul>
                              {items.map(({ role, release, add }) => (
                                <li key={role + release.id}>
                                  {t(add ? 'attach' : 'detach')} · {t(role)} ·{' '}
                                  {options.get(release.id)?.name ?? release.name}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ),
                    )}
                  </details>
                )}
              </div>
            )}
            {!options.size && available.isSuccess && <p className="muted">{t('empty')}</p>}
            {!!options.size && (
              <div className="release-options">
                {roles.map((role) => (
                  <fieldset key={role}>
                    <legend>{t(role)}</legend>
                    {[...options.values()].map((r) => {
                      const applied = initial.releases[role].some((x) => x.id === r.id)
                      const checked = choice[role].some((x) => x.id === r.id)
                      const locked = !canChangeLink(r, role, applied)
                      return (
                        <label key={r.id}>
                          <input
                            type="checkbox"
                            aria-label={t(role) + ' · ' + r.name}
                            checked={checked}
                            disabled={locked || stale || save.isPending || loading}
                            onChange={() =>
                              setChoice({
                                ...choice,
                                [role]: checked
                                  ? choice[role].filter((x) => x.id !== r.id)
                                  : [...choice[role], r],
                              })
                            }
                          />
                          <span>
                            {r.name}
                            {(r.state === 'RELEASED' || r.archived_at) && (
                              <small>{t(r.archived_at ? 'archiveBadge' : r.state)}</small>
                            )}
                          </span>
                        </label>
                      )
                    })}
                  </fieldset>
                ))}
              </div>
            )}
            <More list={available} />
            <p className="small muted">{t('locked')}</p>
            {!stale && !!blocked.length && (
              <div role="alert" className="release-stale">
                <strong>
                  {t('lockedChanges')} · {format(blocked.length)}
                </strong>
                {blocked.map(({ role, release, add }) => (
                  <span key={role + release.id}>
                    {t(add ? 'attach' : 'detach')} · {t(role)} ·{' '}
                    {options.get(release.id)?.name ?? release.name}
                  </span>
                ))}
                <span>{t('lockedAdvice')}</span>
                <button
                  type="button"
                  className="button"
                  onClick={() => setChoice(applyLinks(initial.releases, allowed))}
                >
                  {t('discardBlocked')}
                </button>
              </div>
            )}
            {latest.isError && <Problem reason={latest.error} />}
          </>
        )}
        {!denied && (stale || latest.isError) ? (
          <div role="alert" className="release-stale">
            {t('staleLinks')}{' '}
            <button type="button" className="button" disabled={loading} onClick={() => void reload()}>
              {t('refresh')}
            </button>
          </div>
        ) : (
          save.isError && <Problem reason={save.error} />
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={disabled}>
            {t('save')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export function IssueReleases({ issue }: { issue: IssueDetail }) {
  const [open, setOpen] = useState(false)
  const t = useText(releaseText)
  const edit = issue.permissions.includes('issue.edit')
  if (!edit && !roles.some((r) => issue.releases[r].length)) return null
  return (
    <section className="release-links">
      <div>
        <h3>{t('title')}</h3>
        {edit && (
          <button type="button" className="button compact" onClick={() => setOpen(true)}>
            <Package size={15} />
            {t('editLinks')}
          </button>
        )}
      </div>
      {roles.map(
        (role) =>
          issue.releases[role].length > 0 && (
            <div key={role}>
              <span className="small muted">{t(role)}</span>
              {issue.releases[role].map((r) => (
                <span key={r.id} className="release-tag">
                  {r.name}
                  {r.archived_at ? ' · ' + t('archiveBadge') : ''}
                </span>
              ))}
            </div>
          ),
      )}
      {open && edit && <Picker issue={issue} close={() => setOpen(false)} />}
    </section>
  )
}
