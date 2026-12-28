import { LockKeyhole, Send, ExternalLink } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { ServiceRequest, ServiceResponse } from '../../../packages/contracts/src/service.js'
import { useIssue } from './issue-context'
import { useServiceQuery } from './service-common'
import { common, useText } from './locale'
import { serviceText } from './service-text'
import { queueText } from './queue-text'
import { useCommand, useInvalidate, useSite } from './work-context'
import { Loading } from './frame'
import { Dialog, Problem, Submit } from './ui'
import { FeatureGate } from './features'
import { Attachments } from './Attachments'
import Discussion from './Discussion'
import { SlaCycles } from './SlaCycles'
import { useServiceFiles, FilePicker } from './ServiceFiles'
import { AgentTools } from './AgentTools'
import { Answers } from './ServiceAnswers'
import { SharedDialogue } from './DialogueHistory'

function AgentEditor({ item }: { item: ServiceRequest }) {
  const t = useText(serviceText)
  const base = useText(common)
  const refresh = useInvalidate()
  const files = useServiceFiles({ agent_request_id: item.id })
  const [mode, setMode] = useState<ServiceResponse['visibility']>('INTERNAL')
  const [body, setBody] = useState('')
  const [review, setReview] = useState(false)
  const shared = mode === 'SHARED'
  const allowed = shared ? item.can_reply : item.can_note
  const save = useCommand(async () => {
    setMode('INTERNAL')
    setReview(false)
    setBody('')
    files.reset()
    await refresh('/service/requests', '/service/queues', '/issues/', '/home', '/notifications')
  })
  function choose(value: typeof mode) {
    if (mode === value || save.isPending) return
    setMode(value)
    setReview(false)
    setBody('')
    files.reset()
    save.reset()
  }
  if (!item.can_note && !item.can_reply) return null
  return (
    <form
      className="svc-stack svc-panel"
      onSubmit={(event) => {
        event.preventDefault()
        if (!allowed || !body.trim() || !files.ready || save.isPending) return
        if (shared && !review) {
          setReview(true)
          return
        }
        const input: ServiceResponse = { visibility: mode, body: body.trim(), attachment_ids: files.ids }
        save.mutate({
          path: '/service/requests/' + item.id + '/replies',
          options: { method: 'POST', body: input },
        })
      }}
    >
      <div className="svc-line">
        <label className="svc-check">
          <input
            type="radio"
            name="visibility"
            checked={!shared}
            disabled={!item.can_note || save.isPending}
            onChange={() => choose('INTERNAL')}
          />
          {t('note')}
        </label>
        <label className="svc-check">
          <input
            type="radio"
            name="visibility"
            checked={shared}
            disabled={!item.can_reply || save.isPending}
            onChange={() => choose('SHARED')}
          />
          {t('sharedReply')}
        </label>
      </div>
      <div className={'note ' + (shared ? '' : 'warning')}>
        {!shared && <LockKeyhole aria-hidden size={16} />}
        {t(shared ? 'sharedHint' : 'noteHint')}
      </div>
      {allowed && (
        <>
          {review ? (
            <div className="svc-stack">
              <p className="svc-text">{body.trim()}</p>
              <button
                className="button plain"
                type="button"
                disabled={save.isPending}
                onClick={() => setReview(false)}
              >
                {base('edit')}
              </button>
            </div>
          ) : (
            <label className="field">
              {t('body')}
              <textarea
                className="control"
                required
                rows={4}
                maxLength={30000}
                value={body}
                disabled={save.isPending}
                onChange={(event) => setBody(event.target.value)}
              />
            </label>
          )}
          <FeatureGate module="FILES">
            <FilePicker files={files} disabled={save.isPending} preview={review} />
          </FeatureGate>
          {save.isError && <Problem reason={save.error} />}
          <Submit
            busy={save.isPending}
            disabled={!body.trim() || !files.ready}
            icon={shared ? Send : LockKeyhole}
          >
            {t(shared ? (review ? 'post' : 'reviewReply') : 'saveNote')}
          </Submit>
        </>
      )}
    </form>
  )
}

function Details({ item, project }: { item: ServiceRequest; project: ProjectDetail }) {
  const { path } = useSite()
  const t = useText(serviceText)
  const queue = useText(queueText)
  const issue = useIssue(item.key)
  if (issue.isError) return <Problem reason={issue.error} retry={() => void issue.refetch()} />
  if (issue.isPending) return <Loading />
  if (issue.data.id !== item.issue_id) return <Problem reason={{ status: 404 }} />
  return (
    <div className="svc-base svc-stack">
      <header className="svc-between">
        <h2>{issue.data.summary}</h2>
        <Link className="button" to={path('/i/' + item.key)}>
          <ExternalLink size={16} aria-hidden />
          {t('issue')}
        </Link>
      </header>
      <div className="svc-line">
        <span className="badge">{item.status}</span>
        <span>{item.service}</span>
        <span className="muted">
          {queue(item.channel)} · {item.requester.name}
        </span>
      </div>
      <div className="svc-request-grid">
        <div className="svc-stack">
          <details className="svc-panel" open>
            <summary>{item.form.title}</summary>
            <Answers form={item.form} answers={item.answers} />
          </details>
          <SharedDialogue id={item.id} />
          <FeatureGate module="FILES">
            <Attachments issue={issue.data} />
          </FeatureGate>
          <AgentEditor item={item} />
          <h3>{t('discussion')}</h3>
          <Discussion issue={issue.data} project={project} historyOnly />
        </div>
        <div className="svc-stack">
          <SlaCycles id={item.id} />
          <AgentTools item={item} canEdit={issue.data.permissions.includes('issue.edit')} />
        </div>
      </div>
    </div>
  )
}
export function AgentRequest({
  id,
  project,
  close,
}: {
  id: string
  project: ProjectDetail
  close: () => void
}) {
  const t = useText(serviceText)
  const request = useServiceQuery<ServiceRequest>('/service/requests/' + encodeURIComponent(id), true, 30000)
  const item = request.isSuccess && request.data.project_id === project.id ? request.data : null
  return (
    <Dialog size="wide" title={t('request') + (item ? ' · ' + item.key : '')} onClose={close}>
      {request.isError ? (
        <Problem reason={request.error} retry={() => void request.refetch()} />
      ) : request.isPending ? (
        <Loading />
      ) : item ? (
        <Details project={project} item={item} />
      ) : (
        <Problem reason={{ status: 404 }} />
      )}
    </Dialog>
  )
}
