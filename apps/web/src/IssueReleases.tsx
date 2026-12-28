import { Package } from 'lucide-react'
import { useState } from 'react'
import type { IssueDetail } from '../../../packages/contracts/src/types.js'
import type { Release, ReleaseRef } from '../../../packages/contracts/src/releases.js'
import { failure } from './identity'
import { useIssue, useRefreshIssues } from './issue-context'
import { useText } from './locale'
import { releaseText } from './release-text'
import { Cancel, Dialog, More, Problem, Submit } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import './styles/releases.css'

const roles = ['affects', 'fix'] as const
function Picker({ issue, close }: { issue: IssueDetail; close: () => void }) {
  const t = useText(releaseText)
  const { notify } = useSite()
  const [initial, setInitial] = useState(issue)
  const [choice, setChoice] = useState(initial.releases)
  const available = usePages<Release>('/projects/' + issue.project_id + '/releases?limit=100')
  const options = new Map<string, ReleaseRef>(
    [...initial.releases.fix, ...initial.releases.affects, ...available.items].map((r) => [r.id, r]),
  )
  const refresh = useRefreshIssues()
  const latest = useIssue(issue.key, false)
  const invalidate = useInvalidate()
  const save = useCommand<IssueDetail>(async (updated) => {
    await refresh(updated)
    await invalidate('/releases/', '/projects/')
    close()
    notify(t('changed'))
  })
  const stale = failure(save.error).status === 412 || initial.version !== issue.version
  const dirty = roles.some(
    (k) =>
      choice[k].length !== initial.releases[k].length ||
      choice[k].some((r) => !initial.releases[k].some((b) => b.id === r.id)),
  )
  async function reload() {
    const next = await latest.refetch()
    if (!next.isSuccess) return
    setInitial(next.data)
    setChoice(next.data.releases)
    save.reset()
  }
  return (
    <Dialog title={t('editLinks') + ' · ' + issue.key} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!dirty || stale) return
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
        {!options.size && !available.isPending && <p className="muted">{t('empty')}</p>}
        {!!options.size && (
          <div className="release-options">
            {roles.map((role) => (
              <fieldset key={role}>
                <legend>{t(role)}</legend>
                {[...options.values()].map((r) => {
                  const applied = initial.releases[role].some((x) => x.id === r.id)
                  const checked = choice[role].some((x) => x.id === r.id)
                  const locked = !!r.archived_at || (r.state === 'RELEASED' && (role === 'fix' || applied))
                  return (
                    <label key={r.id}>
                      <input
                        type="checkbox"
                        aria-label={t(role) + ' · ' + r.name}
                        checked={checked}
                        disabled={locked || stale || save.isPending}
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
        {stale ? (
          <div role="alert">
            {latest.isError && <Problem reason={latest.error} />}
            {t('staleLinks')}{' '}
            <button type="button" className="button" onClick={() => void reload()}>
              {t('refresh')}
            </button>
          </div>
        ) : (
          save.isError && <Problem reason={save.error} />
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!dirty || stale}>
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
