import { AtSign, LockKeyhole, MessageSquareReply, Pencil, Send, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { FeatureGate } from './features'
import { Attachments } from './Attachments'
import type { IssueComment, IssueDetail, ProjectDetail } from '../../../packages/contracts/src/types.js'
import { commentBody, discussionThreads, draftKey, loadDraft, mayEditComment, storeDraft, validComment } from './discussion-model'
import { serviceText } from './service-text'
import { discussionText } from './discussion-text'
import { Loading } from './frame'
import { common, useLocale, useText } from './locale'
import { Markdown, MarkdownEditor } from './Markdown'
import { mentionText } from './markdown-tools'
import { errorKey } from './organization'
import { formatDate } from './projects'
import { teamText } from './team-text'
import { Avatar, Cancel, Dialog, Dropdown, More, Problem, SearchBox, Submit, requireConfirmation } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import './styles/discussion.css'

function MentionPicker({ members, insert }: { members: ProjectDetail['members']; insert: (text: string) => void }) {
  const t = useText(discussionText)
  const base = useText(common)
  const [query, setQuery] = useState('')
  const filtered = members.filter(({ name }) => name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <Dropdown className="mention-menu" buttonClass="icon-button" side="start" label={t('mention')}
    trigger={<AtSign size={16} aria-hidden />}>
    {(close) => <>
      <SearchBox value={query} onChange={setQuery} label={t('filter')} clear={base('cancel')} autoFocus />
      {!filtered.length && <span className="menu-caption">{t('noMembers')}</span>}
      {filtered.map((person) => <button type="button" className="menu-item" key={person.id}
        // WebKit can blur the search field and remove the option before its click.
        onMouseDown={(event) => { if (event.button === 0) event.preventDefault() }}
        onClick={() => { insert(mentionText(person.name, person.id)); setQuery(''); close() }}>
        <Avatar name={person.name} id={person.id} size="tiny" />{person.name}
      </button>)}
    </>}
  </Dropdown>
}

interface Context {
  issue: IssueDetail
  project?: ProjectDetail
  historyOnly?: boolean
}

interface EditorProps extends Context {
  parent?: IssueComment
  editing?: IssueComment
  current?: IssueComment
  onEdited?: (saved: IssueComment) => void
  close?: () => void
}

function Composer({ issue, project, parent, editing, current, close, onEdited }: EditorProps) {
  const t = useText(discussionText)
  const base = useText(common)
  const team = useText(teamText)
  const service = useText(serviceText)
  const support = project?.kind === 'SERVICE'
  const { session, tenant, notify } = useSite()
  const invalidate = useInvalidate()
  const key = draftKey({
    tenant: tenant.id, user: session.user.id, issue: issue.id, editing: editing?.id, reply: parent?.parent_id ?? parent?.id,
  })
  const canInternal = issue.permissions.includes('comment.internal') && tenant.role !== 'guest'
  const canShared = issue.permissions.includes('comment.shared')
  const forced = parent?.visibility === 'INTERNAL' || editing?.visibility === 'INTERNAL' || !canShared
  const [restored] = useState(() => {
    const stored = loadDraft(key)
    return stored?.internal && !canInternal ? undefined : stored
  })
  const [body, setBody] = useState(restored?.text ?? editing?.body ?? '')
  const [internal, setInternal] = useState(forced || (support ? canInternal && !editing : !!restored?.internal))
  const [preview, setPreview] = useState(false)
  const [stored, setStored] = useState<boolean | undefined>(restored ? true : undefined)
  const [checked, setChecked] = useState(false)
  const save = useCommand<IssueComment>(async (saved) => {
    if (editing) onEdited?.(saved)
    storeDraft(key, { text: '', internal: false })
    setBody('')
    setStored(undefined)
    setChecked(false)
    setPreview(false)
    if (support && canInternal && !editing) setInternal(true)
    close?.()
    notify(t(editing ? 'updated' : 'posted'))
    await invalidate('/issues/', '/notifications', '/home')
  })
  const stale = Boolean(editing && current && current.version !== editing.version)
  const valid = validComment(body)
  const forbidden = internal ? !canInternal : !canShared
  const message = checked && !valid ? t(body.trim() ? 'tooLong' : 'required') : undefined
  function saveDraft(text: string, restricted: boolean) {
    setStored(storeDraft(key, { text, internal: restricted }) ? (text ? true : undefined) : false)
  }
  function submit() {
    setChecked(true)
    if (!valid || save.isPending || forbidden || (editing && !current)) return
    if (support && !internal && !preview) { setPreview(true); return }
    const command = editing ? {
      path: '/comments/' + editing.id,
      options: { method: 'PATCH' as const, body: { body: body.trim() }, version: current?.version },
    } : {
      path: '/issues/' + issue.id + '/comments',
      options: { method: 'POST' as const, body: commentBody(body, internal, parent) },
    }
    save.mutate(command, {
      onError: (reason) => { if (errorKey(reason) === 'stale') void invalidate('/issues/' + issue.id + '/comments') },
    })
  }
  function onSubmit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); submit() }
  if (forbidden) return <Problem reason={{ status: 403 }} />
  return <form className="composer" onSubmit={onSubmit}
    onKeyDownCapture={stale ? requireConfirmation : undefined}>
    {stale && current && <div className="conflict" role="alert">
      <strong>{t('conflict')}</strong><Markdown>{current.body}</Markdown>
    </div>}
    {support && !internal && preview ? <div className="note">
      <strong>{service('sharedHint')}</strong><Markdown>{body.trim()}</Markdown>
      <button type="button" className="button" onClick={() => setPreview(false)}>{base('edit')}</button>
    </div> : <MarkdownEditor label={editing ? t('edit') : parent ? t('replyTo') + ' ' + parent.author.name : t('comment')}
      value={body} onChange={(text) => { setBody(text); setStored(undefined) }}
      placeholder={t(parent ? 'replyHint' : 'commentHint')} error={message} rows={3}
      extra={project?.members.length ? (insert) => <MentionPicker members={project.members} insert={insert} /> : undefined}
      autoFocus={!!editing || !!parent} onSubmit={submit} />}
    {!editing && canInternal && canShared && !forced && <label className="check">
      <input type="checkbox" checked={internal} onChange={(event) => {
        setInternal(event.target.checked)
        setPreview(false)
        setStored(undefined)
      }} />{t('internal')}
    </label>}
    {support && <strong>{service(internal ? 'note' : 'sharedReply')}</strong>}
    {internal && <div className="note warning"><LockKeyhole size={15} aria-hidden />{t('internalHint')}</div>}
    {stored !== undefined && <span className={'small ' + (stored ? 'muted' : 'negative')} role="status">
      {t(stored ? 'saved' : 'draftFailed')}
    </span>}
    {save.isError && !stale && <Problem reason={save.error} />}
    <div className="composer-actions">
      <button className="button plain compact" type="button" disabled={!body.trim() || save.isPending || stored === true}
        onClick={() => saveDraft(body, internal)}>{t('draft')}</button>
      {stored === true && <button className="icon-button" type="button" title={t('discard')} aria-label={t('discard')}
        disabled={save.isPending} onClick={() => { setBody(editing?.body ?? ''); saveDraft('', false) }}>
        <Trash2 size={15} aria-hidden />
      </button>}
      {close && <Cancel disabled={save.isPending} onClick={close} />}
      <Submit busy={save.isPending} icon={Send}>
        {support && !internal ? service(preview ? 'post' : 'reviewReply') : editing ? stale ? team('reapply') : base('save') : t(parent ? 'reply' : 'send')}
      </Submit>
    </div>
  </form>
}

function RemoveComment({ issue, comment: current, close }: {
  issue: IssueDetail; comment: IssueComment; close: () => void
}) {
  const t = useText(discussionText)
  const { notify } = useSite()
  const invalidate = useInvalidate()
  // Never apply an existing confirmation to text changed in another tab.
  const [comment] = useState(current)
  const stale = current.version !== comment.version
  const remove = useCommand<void>(async () => {
    close()
    notify(t('deleted'))
    await invalidate('/issues/', '/notifications', '/home')
  })
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (remove.isPending || stale) return
    remove.mutate({ path: '/comments/' + comment.id, options: { method: 'DELETE', version: comment.version } }, {
      onError: (reason) => { if (errorKey(reason) === 'stale') void invalidate('/issues/' + issue.id + '/comments') },
    })
  }
  return <Dialog size="small" title={t('remove')} onClose={close} busy={remove.isPending}>
    <form className="dialog-form" onSubmit={submit}>
      <strong>{issue.key} · {comment.author.name}</strong>
      <div className="removal-preview">{comment.body}</div>
      <div className="note warning">{t('confirmRemove')}</div>
      {stale ? <Problem reason={{ status: 412 }} /> : remove.isError && <Problem reason={remove.error} />}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={remove.isPending} />
        <Submit danger busy={remove.isPending} disabled={stale}>{t('remove')}</Submit>
      </div>
    </form>
  </Dialog>
}

function Comment({ issue, project, comment: incoming, root, historyOnly }: Context & { comment: IssueComment; root?: IssueComment }) {
  const t = useText(discussionText)
  const base = useText(common)
  const { session } = useSite()
  const { locale } = useLocale()
  const [mode, setMode] = useState<'reply' | 'remove'>()
  const [editing, setEditing] = useState<IssueComment>()
  // The PATCH response is authoritative before the list refetch finishes.
  // A newer version delivered from a second tab always takes precedence.
  const [saved, setSaved] = useState<IssueComment>()
  const comment = saved?.id === incoming.id && saved.version > incoming.version ? saved : incoming
  const canEdit = !historyOnly && mayEditComment(comment, session.user.id, issue.permissions)
  const internal = comment.visibility === 'INTERNAL'
  const canReply = !historyOnly && (issue.permissions.includes('comment.internal') || (!internal && issue.permissions.includes('comment.shared')))
  const cancel = () => { setMode(undefined); setEditing(undefined) }
  const time = formatDate(comment.created_at, locale, session.user.timezone, true)
  return <article className={'comment' + (internal ? ' internal' : '')}>
    <Avatar name={comment.author.name} id={comment.author.id} size="small" />
    <div className="comment-body">
      <header className="history-heading">
        <strong>{comment.author.name}</strong>
        <time dateTime={comment.created_at}>{time}</time>
        {!comment.deleted_at && comment.version > 1 && <span className="small muted">({t('edited')})</span>}
        {internal && <span className="badge amber"><LockKeyhole size={12} aria-hidden />{t('internal')}</span>}
      </header>
      {comment.deleted_at ? <p className="muted small">{t('deleted')}</p>
        : editing && canEdit ? <Composer issue={issue} project={project} editing={editing} current={comment} onEdited={setSaved} close={cancel} />
        : <>
          <Markdown>{comment.body}</Markdown>
          <FeatureGate module="FILES"><Attachments issue={issue} comment={comment} key={comment.id} /></FeatureGate>
          <div className="comment-tools">
            {canReply && <button className="button plain compact" type="button" onClick={() => setMode('reply')}>
              <MessageSquareReply size={14} aria-hidden />{t('reply')}
            </button>}
            {canEdit && <>
              <button type="button" className="button plain compact" aria-label={t('edit')}
                onClick={() => { setMode(undefined); setEditing(comment) }}>
                <Pencil size={13} aria-hidden />{base('edit')}
              </button>
              <button type="button" className="icon-button" title={t('remove')} aria-label={t('remove')}
                onClick={() => setMode('remove')}><Trash2 size={14} aria-hidden /></button>
            </>}
          </div>
          {mode === 'reply' && canReply &&
            <Composer issue={issue} project={project} parent={internal ? comment : root ?? comment} close={cancel} />}
          {mode === 'remove' && canEdit && <RemoveComment issue={issue} comment={comment} close={cancel} />}
        </>}
    </div>
  </article>
}

export default function Discussion({ issue, project, historyOnly }: Context) {
  const t = useText(discussionText)
  const list = usePages<IssueComment>('/issues/' + issue.id + '/comments')
  const allowed = issue.permissions.includes('comment.shared') || issue.permissions.includes('comment.internal')
  return <div className="discussion">
    {allowed && !historyOnly && <Composer issue={issue} project={project} key={issue.id} />}
    {list.isPending && <Loading />}
    {list.isError && <Problem reason={list.error} retry={() => void list.refetch()} />}
    {list.isSuccess && (!list.items.length ? <p className="muted small">{t('empty')}</p> : <>
      {discussionThreads(list.items).map(({ root, replies }) => <div key={root.id} className="thread">
        <Comment issue={issue} historyOnly={historyOnly} project={project} comment={root} />
        {!!replies.length && <div className="thread-replies">
          {replies.map((reply) => <Comment key={reply.id} historyOnly={historyOnly} issue={issue} project={project} comment={reply} root={root} />)}
        </div>}
      </div>)}
      <More list={list} />
    </>)}
  </div>
}
