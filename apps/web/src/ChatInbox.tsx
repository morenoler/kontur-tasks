import {ordinaryType} from '../../../packages/contracts/src/ops-options.js'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, ExternalLink, MessagesSquare, Plus } from 'lucide-react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { ChatProposal, ChatConfirm } from '../../../packages/contracts/src/provider-actions.js'
import { useText } from './locale'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import { useCatalogLabel } from './project-context'
import { providerText } from './provider-text'
import { integrationText } from './integration-text'
import { issueRoute } from './issue-model'
import { Dialog, Cancel, Submit, Problem, More, requireConfirmation } from './ui'
import './styles/providers.css'

function ConfirmMessage({
  project,
  proposal,
  close,
}: {
  project: ProjectDetail
  proposal: ChatProposal
  close: () => void
}) {
  const t = useText(providerText),
    services = useText(integrationText)
  const label = useCatalogLabel()
  const { notify, path } = useSite()
  const invalidate = useInvalidate()
  const navigate = useNavigate()
  const types = project.types.filter((type) => ordinaryType(type) && type.level >= 0)
  const [type_id, select] = useState(types.find((item) => !item.level)?.id ?? types[0]?.id ?? '')
  const [summary, rename] = useState([...proposal.message_text.split(/\r?\n/, 1)[0]!].slice(0, 255).join(''))
  const [description, describe] = useState(proposal.message_text)
  const [checked, confirm] = useState(false)
  const create = useCommand<{ issue_id: string; key: string }>((result) => {
    close()
    void invalidate('/chat/requests', '/issues/', '/projects/', '/search', '/home', '/boards/')
    notify(t('created') + ' · ' + result.key)
    navigate(path(issueRoute(result.key)))
  })
  const ready = !!summary.trim() && !!type_id && checked && proposal.project_id === project.id
  return (
    <Dialog
      size="wide"
      title={t('create') + ' · ' + services(proposal.provider)}
      busy={create.isPending}
      onClose={close}
    >
      <form
        className="dialog-form"
        onKeyDownCapture={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || create.isPending) return
          const body: ChatConfirm = { project_id: project.id, type_id, summary: summary.trim(), description }
          create.mutate({
            path: '/chat/requests/' + proposal.id + '/confirm',
            options: { method: 'POST', version: proposal.version, body },
          })
        }}
      >
        <a
          className="chat-message-source"
          target="_blank"
          rel="noopener noreferrer"
          href={proposal.message_url}
        >
          {t('source')} <ExternalLink size={14} aria-hidden />
        </a>
        <div className="grid-pair">
          <label className="field">
            {t('project')}
            <input className="control" readOnly value={project.key + ' · ' + project.name} />
          </label>
          <label className="field">
            {t('type')}
            <select
              className="control"
              required
              value={type_id}
              onChange={(event) => {
                select(event.target.value)
                confirm(false)
              }}
            >
              {types.map((item) => (
                <option key={item.id} value={item.id}>
                  {label(item)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          {t('summary')}
          <input
            data-focus
            className="control"
            required
            maxLength={255}
            value={summary}
            onChange={(event) => {
              rename(event.target.value)
              confirm(false)
            }}
          />
        </label>
        <label className="field">
          {t('description')}
          <textarea
            className="control"
            rows={6}
            maxLength={100000}
            value={description}
            onChange={(event) => {
              describe(event.target.value)
              confirm(false)
            }}
          />
        </label>
        <label className="chat-confirm">
          <input
            type="checkbox"
            required
            checked={checked}
            onChange={(event) => confirm(event.target.checked)}
          />
          {t('confirm')}
        </label>
        {create.isError && <Problem reason={create.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={create.isPending} />
          <Submit busy={create.isPending} disabled={!ready} icon={Plus}>
            {t('create')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
export function ChatInbox({ project }: { project: ProjectDetail }) {
  const t = useText(providerText),
    services = useText(integrationText)
  const list = usePages<ChatProposal>('/chat/requests?project_id=' + project.id, true, () => 30000)
  const [open, show] = useState<ChatProposal | 'all'>()
  if (!list.isSuccess || !list.items.length) return null
  const close = () => show(undefined)
  const selected = open === 'all' ? undefined : list.items.find((item) => item.id === open?.id)
  return (
    <>
      <button
        type="button"
        className="button compact chat-inbox"
        onClick={() => show(list.items.length === 1 && !list.hasNextPage ? list.items[0] : 'all')}
      >
        <MessagesSquare size={16} aria-hidden />
        {t('messages')} · {list.items.length}
        {list.hasNextPage ? '+' : ''}
      </button>
      {selected ? (
        <ConfirmMessage key={selected.id} proposal={selected} project={project} close={close} />
      ) : (
        open && (
          <Dialog title={t('messages')} onClose={close}>
            <div className="dialog-form">
              {list.items.map((item) => (
                <button type="button" className="chat-message" key={item.id} onClick={() => show(item)}>
                  <span>
                    <strong>{services(item.provider)}</strong> · {item.message_text.slice(0, 180)}
                    {item.message_text.length > 180 && '…'}
                  </span>
                  <ArrowRight size={16} aria-hidden />
                </button>
              ))}
              <More list={list} />
            </div>
          </Dialog>
        )
      )}
    </>
  )
}
