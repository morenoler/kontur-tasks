import { Link2, Unlink, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type { IssueDetail, IssueLink as Edge, IssueRef } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { failure } from './identity'
import { IssueLink, useIssue, useRefreshIssues } from './issue-context'
import { issueText } from './issue-text'
import { useText } from './locale'
import { quickFilter } from './search-model'
import { useSearch } from './search-query'
import { teamText } from './team-text'
import { Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useDebounced, useSite } from './work-context'

const kinds = ['RELATES', 'BLOCKS', 'DUPLICATES'] as const
function relation(kind: unknown, direction?: unknown) {
  if (kind === 'BLOCKS') return direction === 'INCOMING' ? 'blockedBy' : 'blocks'
  if (kind === 'DUPLICATES') return direction === 'INCOMING' ? 'duplicatedBy' : 'duplicates'
  return 'relates'
}

export function LinkHistory({ value }: { value: unknown }) {
  const t = useText(issueText)
  if (
    !value ||
    typeof value !== 'object' ||
    !('key' in value) ||
    typeof value.key !== 'string' ||
    !('kind' in value) ||
    !('direction' in value)
  )
    return <>{t('inaccessible')}</>
  return (
    <>
      {t(relation(value.kind, value.direction))} <IssueLink issueKey={value.key}>{value.key}</IssueLink>
    </>
  )
}

function PickIssue({ exclude, choose }: { exclude: string; choose: (row: IssueRef) => void }) {
  const t = useText(issueText)
  const [query, setQuery] = useState('')
  const value = query.trim()
  const term = useDebounced(value, 350)
  const searching = !!value && value === term
  const results = useSearch(quickFilter(term), searching, true)
  const items = results.items.filter((item) => item.id !== exclude)
  return (
    <div>
      <label className="field">
        {t('linkSearch')}
        <input
          data-focus
          className="control"
          type="search"
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {value && (!searching || results.isPending) && <Loading />}
      {searching && results.isError && (
        <Problem reason={results.error} retry={() => void results.refetch()} />
      )}
      {searching && results.isSuccess && (
        <div className="peer-results">
          {!items.length && !results.hasNextPage && (
            <p className="small muted" role="status">
              {t('noPeers')}
            </p>
          )}
          {items.map((row) => (
            <button className="menu-item" type="button" key={row.id} onClick={() => choose(row)}>
              <span className="issue-key">{row.key}</span>
              <span>{row.summary}</span>
            </button>
          ))}
          <More list={results} />
        </div>
      )}
    </div>
  )
}

function LinkDialog({ issue, remove, close }: { issue: IssueDetail; remove?: Edge; close: () => void }) {
  const t = useText(issueText)
  const team = useText(teamText)
  const { notify } = useSite()
  const refresh = useRefreshIssues()
  const [revision] = useState(issue.version)
  const [selected, setSelected] = useState<IssueRef>()
  const [kind, setKind] = useState<Edge['kind']>('RELATES')
  const peer = useIssue(selected?.key ?? '', !!selected)
  const allowed =
    peer.isSuccess && peer.data.id === selected?.id && peer.data.permissions.includes('issue.link')
  const exists = issue.links.some((link) => link.id === remove?.id)
  const duplicate =
    !!selected &&
    issue.links.some(
      (link) => link.issue.id === selected.id && link.kind === kind && link.direction !== 'INCOMING',
    )
  const save = useCommand(async () => {
    await refresh()
    notify(t(remove ? 'unlinked' : 'linked'))
    close()
  })
  const stale = issue.version !== revision
  const pending = save.isPending
  const usable = remove ? exists && remove.can_remove : allowed && !duplicate
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!usable || pending) return
    const path = '/issues/' + issue.id + '/links'
    const version = issue.version
    if (remove) save.mutate({ path: path + '/' + remove.id, options: { method: 'DELETE', version } })
    else if (selected)
      save.mutate({
        path,
        options: { method: 'POST', version, body: { target_id: selected.id, kind } },
      })
  }
  const title = t(remove ? 'removeLink' : 'addLink')
  return (
    <Dialog title={title} onClose={close} busy={pending}>
      <form
        className="dialog-form issue-link-form"
        onSubmit={submit}
        onKeyDownCapture={stale ? requireConfirmation : undefined}
      >
        <strong>
          {issue.key} · {issue.summary}
        </strong>
        {stale && (
          <div role="alert" className="note warning">
            {t('conflict')}
          </div>
        )}
        {remove ? (
          <>
            <span>
              {t(relation(remove.kind, remove.direction))} · {remove.issue.key} · {remove.issue.summary}
            </span>
            <p className="note warning">{t('unlinkHint')}</p>
            {!exists && <p role="status">{t('unlinked')}</p>}
          </>
        ) : (
          <>
            <label className="field">
              {t('linkType')}
              <select
                className="control"
                value={kind}
                disabled={pending}
                onChange={(event) => {
                  setKind(event.target.value as Edge['kind'])
                  save.reset()
                }}
              >
                {kinds.map((value) => (
                  <option key={value} value={value}>
                    {t(relation(value))}
                  </option>
                ))}
              </select>
            </label>
            {!selected ? (
              <PickIssue
                exclude={issue.id}
                choose={(row) => {
                  setSelected(row)
                  save.reset()
                }}
              />
            ) : (
              <div className="selected-peer">
                <span>
                  {selected.key} · {peer.data?.summary ?? selected.summary}
                </span>
                <button
                  type="button"
                  className="icon-button"
                  disabled={pending}
                  aria-label={t('selectOther')}
                  onClick={() => {
                    setSelected(undefined)
                    save.reset()
                  }}
                >
                  <X size={16} aria-hidden />
                </button>
              </div>
            )}
            {selected && peer.isPending && <Loading />}
            {selected && peer.isError && <Problem reason={peer.error} retry={() => void peer.refetch()} />}
            {selected && peer.isSuccess && !allowed && <Problem reason={{ status: 403 }} />}
            {duplicate && (
              <p role="alert" className="note warning">
                {t('linkExists')}
              </p>
            )}
          </>
        )}
        {save.isError && (
          <Problem
            reason={save.error}
            retry={failure(save.error).status === 412 ? () => void refresh() : undefined}
          />
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={pending} />
          <Submit disabled={!usable} busy={pending} danger={!!remove}>
            {stale ? team('reapply') : title}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export function LinkedIssues({ issue }: { issue: IssueDetail }) {
  const t = useText(issueText)
  const [action, setAction] = useState<'add' | Edge>()
  const writable = issue.permissions.includes('issue.link')
  return (
    <section className="related-issues" aria-label={t('links')}>
      <header>
        <h3>
          {t('links')} <span className="badge">{issue.links.length}</span>
        </h3>
        {writable && (
          <button className="button plain compact" type="button" onClick={() => setAction('add')}>
            <Link2 size={15} aria-hidden />
            {t('addLink')}
          </button>
        )}
      </header>
      {!issue.links.length && <p className="muted small">{t('noLinkedIssues')}</p>}
      {issue.links.map((link) => (
        <div className="linked-row" key={link.id}>
          <IssueLink className="linked-peer" issueKey={link.issue.key}>
            <span className="small muted">{t(relation(link.kind, link.direction))}</span>
            <span>
              <strong className="issue-key">{link.issue.key}</strong> {link.issue.summary}
            </span>
          </IssueLink>
          {link.can_remove && (
            <button
              type="button"
              className="icon-button"
              onClick={() => setAction(link)}
              title={t('removeLink')}
              aria-label={t('removeLink') + ' · ' + link.issue.key}
            >
              <Unlink size={15} aria-hidden />
            </button>
          )}
        </div>
      ))}
      {writable && action && (
        <LinkDialog
          issue={issue}
          remove={action === 'add' ? undefined : action}
          close={() => setAction(undefined)}
        />
      )}
    </section>
  )
}
