import { Plus, X } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { Goal, GoalLink } from '../../../packages/contracts/src/goals.js'
import { useText } from './locale'
import { goalText } from './goal-text'
import { linkBody, setPrimary } from './goal-model'
import { GoalFooter } from './GoalFields'
import { IssueLink } from './issue-context'
import { useProjects } from './project-context'
import { quickFilter } from './search-model'
import { useSearch } from './search-query'
import { Dialog, More, Problem, requireConfirmation } from './ui'
import { useCommand, useDebounced, useRefreshAccess, useSite } from './work-context'

export function LinkedItems({ links }: { links: GoalLink[] }) {
  const t = useText(goalText)
  const { path } = useSite()
  return (
    <ul className="goal-links">
      {links.map((link) => (
        <li key={link.id}>
          <span className="muted small">{t(link.primary ? 'primary' : link.kind)}</span>
          {link.kind === 'PROJECT' ? (
            <Link to={path('/p/' + link.key + '/summary')}>
              {link.key} · {link.name}
            </Link>
          ) : (
            <IssueLink issueKey={link.key}>
              {link.key} · {link.name}
            </IssueLink>
          )}
          {link.primary && (
            <div className="goal-marks">
              {sync.map((item) => link[item] && <span key={item}>{t(item)}</span>)}
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}
const sync = ['sync_name', 'sync_dates', 'sync_labels'] as const
function SearchFields({
  links,
  add,
}: {
  links: GoalLink[]
  add: (kind: GoalLink['kind'], target_id: string, key: string, name: string) => void
}) {
  const t = useText(goalText)
  const [query, search] = useState('')
  const term = useDebounced(query.trim())
  const [project, select] = useState('')
  const projects = useProjects()
  const issues = useSearch(quickFilter(term), !!term, true)
  const has = (id: string) => links.some((link) => link.target_id === id)
  const target = projects.isError ? undefined : projects.items.find((p) => p.id === project && !has(p.id))
  const matches = (issues.isError ? [] : issues.items).filter((issue) => !has(issue.id))
  return (
    <>
      <div className="goal-add-project">
        <label className="field">
          {t('linkProject')}
          <select className="control" value={project} onChange={(e) => select(e.target.value)}>
            <option value="">{t('selectProject')}</option>
            {!projects.isError &&
              projects.items
                .filter((p) => !has(p.id) && !p.archived_at)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.key} · {p.name}
                  </option>
                ))}
          </select>
        </label>
        <button
          className="button"
          type="button"
          disabled={!target}
          onClick={() => {
            if (target) {
              add('PROJECT', target.id, target.key, target.name)
              select('')
            }
          }}
        >
          <Plus size={16} aria-hidden />
          {t('addProject')}
        </button>
      </div>
      {projects.isError && <Problem reason={projects.error} />}
      <More list={projects} />
      <label className="field">
        {t('searchIssue')}
        <input
          className="control"
          type="search"
          value={query}
          onChange={(e) => search(e.target.value)}
          maxLength={255}
        />
      </label>
      {term && term === query.trim() && (
        <div className="goal-search">
          {issues.isPending && (
            <span className="muted small" role="status">
              {t('loading')}
            </span>
          )}
          {issues.isError && <Problem reason={issues.error} retry={() => void issues.refetch()} />}
          {issues.isSuccess && !matches.length && (
            <span className="muted small" role="status">
              {t('noIssues')}
            </span>
          )}
          {matches.map((issue) => (
            <button
              type="button"
              key={issue.id}
              className="button plain"
              aria-label={t('add') + ' · ' + issue.key}
              onClick={() => {
                add(issue.type?.level === 1 ? 'EPIC' : 'ISSUE', issue.id, issue.key, issue.summary)
                search('')
              }}
            >
              <Plus size={16} aria-hidden />
              <span>
                {issue.key} · {issue.summary}
              </span>
            </button>
          ))}
          <More list={issues} />
        </div>
      )}
    </>
  )
}
export function GoalLinks({ goal, close }: { goal: Goal; close: () => void }) {
  const t = useText(goalText)
  const syncAccess = useRefreshAccess()
  const { notify } = useSite()
  const [links, set] = useState(goal.links)
  const save = useCommand<Goal>(async () => {
    await syncAccess()
    close()
    notify(t('saved'))
  })
  const body = linkBody(links)
  const ready = JSON.stringify(body) !== JSON.stringify(linkBody(goal.links))
  function add(kind: GoalLink['kind'], target_id: string, key: string, name: string) {
    if (links.some((link) => link.target_id === target_id) || links.length >= 100) return
    set([
      ...links,
      {
        kind,
        target_id,
        key,
        name,
        id: target_id,
        primary: false,
        sync_name: false,
        sync_dates: false,
        sync_labels: false,
      },
    ])
  }
  return (
    <Dialog size="wide" title={t('editLinks')} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form goal-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (ready)
            save.mutate({
              path: '/goals/' + goal.id + '/links',
              options: { method: 'PUT', version: goal.version, body: { links: body } },
            })
        }}
      >
        <p className="muted small">{t('linksHint')}</p>
        {links.length < 100 ? (
          <SearchFields links={links} add={add} />
        ) : (
          <p className="note">{t('linksLimit')}</p>
        )}
        <ul className="goal-links">
          {links.map((link) => (
            <li key={link.id}>
              <div className="goal-line">
                <div>
                  <small className="muted">{t(link.kind)}</small>
                  <p>
                    {link.key} · {link.name}
                  </p>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('remove') + ' · ' + link.key}
                  onClick={() => set(links.filter((item) => item !== link))}
                >
                  <X size={15} aria-hidden />
                </button>
              </div>
              {link.kind === 'EPIC' && (
                <label className="goal-check">
                  <input
                    type="checkbox"
                    checked={link.primary}
                    onChange={(e) => set(setPrimary(links, e.target.checked ? link.target_id : null))}
                  />
                  {t('primary')}
                </label>
              )}
              {link.primary && (
                <>
                  <p className="small muted">{t('syncHint')}</p>
                  <div className="goal-sync">
                    {sync.map((item) => (
                      <label key={item} className="goal-check">
                        <input
                          type="checkbox"
                          checked={link[item]}
                          onChange={(e) =>
                            set(
                              links.map((other) =>
                                other === link ? { ...link, [item]: e.target.checked } : other,
                              ),
                            )
                          }
                        />
                        {t(item)}
                      </label>
                    ))}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
        <GoalFooter close={close} save={save} ready={ready} />
      </form>
    </Dialog>
  )
}
