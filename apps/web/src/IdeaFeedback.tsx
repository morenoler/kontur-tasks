import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Link2, Unlink } from 'lucide-react'
import type { Idea } from '../../../packages/contracts/src/ideas.js'
import type { IdeaSignalPage, SignalSummary, SignalDetail } from '../../../packages/contracts/src/feedback.js'
import { useText } from './locale'
import { useCommand, usePages, useSite } from './work-context'
import { Cancel, More, Problem } from './ui'
import { Loading } from './frame'
import { SelectField, useServiceQuery } from './service-common'
import { SaveProblem, useDiscoveryRefresh } from './DiscoveryControls'
import { feedbackText } from './feedback-text'
import { feedbackPath, inboxPath, signalPath } from './feedback-model'
import { ideaPath } from './discovery-model'
import { Excerpts, Reach, SignalRow } from './FeedbackSignal'

function OpenSignal({ id, project, href }: { id: string; project: string; href: string }) {
  const navigate = useNavigate()
  const q = useServiceQuery<SignalDetail>(signalPath(id), true, 30000)
  if (q.isPending) return <Loading />
  if (q.isError || q.data.project_id !== project)
    return <Problem reason={q.error ?? { status: 404 }} retry={() => void q.refetch()} />
  return <Excerpts value={q.data} open={(item) => navigate(href + '?item=' + item)} />
}
export default function IdeaFeedback({ item, canEdit }: { item: Idea; canEdit: boolean }) {
  const { path } = useSite()
  const t = useText(feedbackText)
  const [id, select] = useState('')
  const [expanded, open] = useState('')
  const [removing, confirm] = useState('')
  const href = path(feedbackPath(item.project_key))
  const root = ideaPath(item.id) + '/signals'
  const list = usePages<SignalSummary>(root, true, () => 30000)
  const summary = (list.data?.pages[0] as IdeaSignalPage | undefined)?.totals
  const options = usePages<SignalSummary>(inboxPath(item.project_id) + '/signals?limit=100', canEdit)
  const available = options.items.filter((row) => !list.items.some((s) => s.id === row.id))
  const selected = available.find((s) => s.id === id)
  const refresh = useDiscoveryRefresh()
  const save = useCommand(async () => {
    select('')
    confirm('')
    await refresh()
  })
  const navigate = useNavigate()
  return (
    <section className="svc-stack feedback-info">
      <div className="svc-between">
        <h3>{t('totals')}</h3>
        <Link to={href}>{t('openInbox')}</Link>
      </div>
      {list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : (
        <>
          {summary && <Reach value={summary} />}
          {!list.items.length && <p className="muted">{t('noSignals')}</p>}
          {list.items.map((row) => (
            <article key={row.id} className="svc-group svc-stack">
              <div className="svc-between">
                <SignalRow
                  item={row}
                  expanded={expanded === row.id}
                  open={() => open(expanded === row.id ? '' : row.id)}
                />
                {canEdit && (
                  <button
                    type="button"
                    className="button compact"
                    disabled={save.isPending}
                    onClick={() => {
                      confirm(row.id)
                      save.reset()
                    }}
                  >
                    <Unlink size={15} aria-hidden />
                    {t('removeLink')}
                  </button>
                )}
              </div>
              {removing === row.id && canEdit && (
                <div className="svc-stack" role="group" aria-label={t('removeLink')}>
                  <p>{t('unlinkHint')}</p>
                  <div className="svc-actions">
                    <Cancel onClick={() => confirm('')} disabled={save.isPending} />
                    <button
                      type="button"
                      className="button danger"
                      disabled={save.isPending}
                      onClick={() =>
                        save.mutate({
                          path: root + '/' + row.id,
                          options: { method: 'DELETE', version: item.version },
                        })
                      }
                    >
                      {t('confirm')}
                    </button>
                  </div>
                </div>
              )}
              {expanded === row.id && <OpenSignal project={item.project_id} id={row.id} href={href} />}
            </article>
          ))}
          <More list={list} />
        </>
      )}
      {canEdit && (
        <>
          <div className="svc-line idea-baseline">
            <SelectField
              label={t('selectSignal')}
              value={selected?.id ?? ''}
              onChange={(v) => {
                select(v)
                save.reset()
              }}
            >
              <option value="">{t('choose')}</option>
              {available.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.title ?? t('partial')}
                </option>
              ))}
            </SelectField>
            <button
              type="button"
              className="button"
              disabled={!selected || save.isPending}
              onClick={() =>
                save.mutate({
                  path: root,
                  options: { method: 'POST', version: item.version, body: { signal_id: id } },
                })
              }
            >
              <Link2 size={16} aria-hidden />
              {t('linkSignal')}
            </button>
          </div>
          {selected && (
            <button type="button" className="idea-link" onClick={() => navigate(href + '?signal=' + id)}>
              {t('details')}
            </button>
          )}
          {options.isError && <Problem reason={options.error} retry={() => void options.refetch()} />}
          <More list={options} />
        </>
      )}
      {save.isError && <SaveProblem error={save.error} />}
    </section>
  )
}
