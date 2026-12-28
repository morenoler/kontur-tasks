import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Building2, Link2, Plus, Users } from 'lucide-react'
import type { Idea } from '../../../packages/contracts/src/ideas.js'
import type { DiscoveryConfig } from '../../../packages/contracts/src/discovery.js'
import type { SignalDetail, SignalSummary } from '../../../packages/contracts/src/feedback.js'
import { useText } from './locale'
import { useCommand, usePages, useSite } from './work-context'
import { SelectField, useServiceQuery, useServiceTime } from './service-common'
import { Dialog, More, Problem } from './ui'
import { Loading } from './frame'
import { feedbackText } from './feedback-text'
import { signalPath } from './feedback-model'
import { discoveryPath, ideasPath, ideaPath } from './discovery-model'
import { useDiscoveryRefresh, SaveProblem } from './DiscoveryControls'
import IdeaEditor from './IdeaEditor'

export function Reach({ value }: { value: Pick<SignalSummary, 'customers' | 'organizations'> }) {
  const t = useText(feedbackText)
  return (
    <div className="feedback-counts">
      <span>
        <Users size={15} aria-hidden />
        {t('customers')} <b>{value.customers}</b>
      </span>
      <span>
        <Building2 size={15} aria-hidden />
        {t('companies')} <b>{value.organizations}</b>
      </span>
    </div>
  )
}

export function SignalRow({
  item,
  open,
  expanded,
}: {
  item: SignalSummary
  open: () => void
  expanded?: boolean
}) {
  const t = useText(feedbackText)
  const time = useServiceTime()
  return (
    <div className="feedback-row">
      <button type="button" className="idea-link" aria-expanded={expanded} onClick={open}>
        {item.title ?? t('partial')}
      </button>
      <span className="small muted">{time(item.created_at)}</span>
      <Reach value={item} />
    </div>
  )
}

export function Excerpts({ value, open }: { value: SignalDetail; open: (id: string) => void }) {
  const t = useText(feedbackText)
  const time = useServiceTime()
  return (
    <div className="svc-stack">
      {value.excerpts.map((piece, index) => (
        <article className="svc-stack svc-group" key={index}>
          <div className="svc-between">
            <strong>
              {piece.author} · {piece.organization}
            </strong>
            <span className="small muted">{time(piece.occurred_at)}</span>
          </div>
          <blockquote className="feedback-quote">{piece.quote}</blockquote>
          <div className="svc-between">
            <span className="small muted">
              {piece.source_name} · {t('revision')} {piece.revision}
            </span>
            <button type="button" className="button compact" onClick={() => open(piece.item_id)}>
              {t('openFeedback')}
            </button>
          </div>
        </article>
      ))}
    </div>
  )
}
function AttachToIdea({ signal }: { signal: SignalDetail }) {
  const t = useText(feedbackText)
  const [id, choose] = useState('')
  const options = usePages<Idea>(ideasPath(signal.project_id) + '?limit=100')
  const available = options.items.filter((item) => !signal.ideas.some((i) => i.id === item.id))
  const selected = available.find((item) => item.id === id)
  const refresh = useDiscoveryRefresh()
  const save = useCommand(async () => {
    choose('')
    await refresh()
  })
  return (
    <div className="svc-stack">
      <div className="svc-line idea-baseline">
        <SelectField
          label={t('linkIdea')}
          value={selected?.id ?? ''}
          onChange={(v) => {
            choose(v)
            save.reset()
          }}
        >
          <option value="">{t('choose')}</option>
          {available.map((i) => (
            <option key={i.id} value={i.id}>
              {i.title}
            </option>
          ))}
        </SelectField>
        <button
          className="button"
          type="button"
          disabled={!selected || save.isPending}
          onClick={() => {
            if (selected)
              save.mutate({
                path: ideaPath(selected.id) + '/signals',
                options: {
                  method: 'POST',
                  body: { signal_id: signal.id },
                  version: selected.version,
                },
              })
          }}
        >
          <Link2 size={15} aria-hidden />
          {t('link')}
        </button>
      </div>
      <More list={options} />
      {options.isError && <Problem reason={options.error} retry={() => void options.refetch()} />}
      {save.isError && <SaveProblem error={save.error} />}
    </div>
  )
}

export default function FeedbackSignal({
  id,
  projectKey,
  config,
  close,
  open,
  created,
}: {
  id: string
  projectKey: string
  config: DiscoveryConfig
  close: () => void
  open: (id: string) => void
  created: (idea: Idea) => void
}) {
  const t = useText(feedbackText)
  const { path } = useSite()
  const [editor, show] = useState(false)
  const query = useServiceQuery<SignalDetail>(signalPath(id), true, 30000)
  const signal = query.data
  if (query.isError || !signal || signal.project_id !== config.project_id)
    return (
      <Dialog title={t('signal')} onClose={close}>
        {query.isPending ? (
          <Loading />
        ) : (
          <Problem reason={query.error ?? { status: 404 }} retry={() => void query.refetch()} />
        )}
      </Dialog>
    )
  const canCreate = config.can_edit && config.can_create
  if (editor && canCreate)
    return <IdeaEditor signalId={id} config={config} close={() => show(false)} saved={created} />
  return (
    <Dialog title={signal.title ?? t('partial')} size="drawer" onClose={close}>
      <div className="svc-form svc-stack feedback-info">
        <Reach value={signal} />
        <Excerpts value={signal} open={open} />
        <section className="svc-group svc-stack">
          <div className="svc-between">
            <h3>
              {t('ideas')} · {signal.ideas.length}
            </h3>
            {canCreate && (
              <button type="button" className="button primary" onClick={() => show(true)}>
                <Plus size={16} aria-hidden />
                {t('newIdea')}
              </button>
            )}
          </div>
          {signal.ideas.map((idea) => (
            <Link key={idea.id} to={path(discoveryPath(projectKey) + '?idea=' + idea.id)}>
              {idea.title}
            </Link>
          ))}
          {config.can_edit && <AttachToIdea signal={signal} />}
        </section>
      </div>
    </Dialog>
  )
}
