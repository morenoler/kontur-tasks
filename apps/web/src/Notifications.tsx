import { Bell, BellDot, CheckCheck, Inbox } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { opsHref } from './ops-model'
import { discussionText } from './discussion-text'
import { Loading } from './frame'
import { IssueLink } from './issue-context'
import { useLocale, useText } from './locale'
import { errorKey } from './organization'
import { formatDate } from './projects'
import type { NotificationItem } from './read-models'
import { Avatar, Blank, Dropdown, More, Problem } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import './styles/discussion.css'

function Entry({ entry, close }: { entry: NotificationItem; close: () => void }) {
  const t = useText(discussionText)
  const { locale } = useLocale()
  const { session, path } = useSite()
  const invalidate = useInvalidate()
  const mark = useCommand<NotificationItem>(async () => { await invalidate('/notifications') })
  function markRead() {
    if (entry.read || mark.isPending) return
    mark.mutate({
      path: '/notifications/' + entry.id,
      options: { method: 'PATCH', version: entry.version, body: { read: true } },
    }, {
      onError: (reason) => { if (errorKey(reason) === 'stale') void invalidate('/notifications') },
    })
  }
  const [message, system] = ({
    ASSIGNED: ['assigned', 'assignedBySystem'],
    MENTIONED: ['mentioned', 'mentionedBySystem'],
    WORKFLOW: ['workflow', 'workflowBySystem'],
    WATCHING:['watching','watchingBySystem'],
    PARTICIPATING:['participating','participatingBySystem'],
    APPROVAL: ['approval', 'approvalBySystem'],
    INCIDENT: ['incidentCall', 'incidentCallBySystem'],
  } as const)[entry.kind]
  const { incident, change } = entry
  const target = incident ? opsHref(incident.project_key, incident.service_id, 'incidents', incident.incident_id)
    : change ? opsHref(change.project_key, change.service_id, 'changes', change.change_id) : null
  const onClick = () => { markRead(); close() }
  const content = <>
      {entry.actor ? <Avatar size="small" name={entry.actor.name} id={entry.actor.id} /> : <Bell size={17} aria-hidden />}
      <span className="notification-body">
        <span>{entry.actor ? <><strong>{entry.actor.name}</strong> {t(message)}</>
          : t(system)}</span>
        {entry.message && <span>{entry.message}</span>}
        <span>{entry.issue.key} · {entry.issue.summary}</span>
        <time dateTime={entry.created_at}>{formatDate(entry.created_at, locale, session.user.timezone, true)}</time>
      </span>
  </>
  return <article className={'notification-entry' + (entry.read ? '' : ' unread')}>
    {target ? <Link className="notification-link" to={path(target)} onClick={onClick}>{content}</Link>
      : <IssueLink className="notification-link" issueKey={entry.issue.key} onClick={onClick}>{content}</IssueLink>}
    {!entry.read && <button className="icon-button" disabled={mark.isPending} type="button" aria-label={t('read')}
      title={t('read')} onClick={markRead}><CheckCheck size={17} aria-hidden /></button>}
    {mark.isError && <Problem reason={mark.error} />}
  </article>
}

function InboxFeed({ close }: { close: () => void }) {
  const t = useText(discussionText)
  const [unread, setUnread] = useState(false)
  const list = usePages<NotificationItem>('/notifications' + (unread ? '?unread_only=true' : ''))
  return <>
    <header className="feed-header">
      <h2>{t('notifications')}</h2>
      <div className="view-tabs">
        <button type="button" className={'view-tab' + (!unread ? ' active' : '')} aria-pressed={!unread}
          onClick={() => setUnread(false)}>{t('all')}</button>
        <button type="button" className={'view-tab' + (unread ? ' active' : '')} aria-pressed={unread}
          onClick={() => setUnread(true)}>{t('unread')}</button>
      </div>
    </header>
    {list.isPending && <Loading />}
    {list.isError && <Problem reason={list.error} retry={() => void list.refetch()} />}
    {list.isSuccess && (!list.items.length ?
      <Blank icon={Inbox} title={t(unread ? 'noUnread' : 'noNotifications')}
        hint={unread ? undefined : t('noNotificationsHint')} /> : <>
        {list.items.map((entry) => <Entry key={entry.id} entry={entry} close={close} />)}
        <More list={list} />
      </>)}
  </>
}

export function Notifications() {
  const t = useText(discussionText)
  const unseen = usePages<NotificationItem>('/notifications?unread_only=true&limit=1')
  const unread = unseen.isSuccess && unseen.items.length > 0
  return <Dropdown className="notifications-menu" buttonClass="icon-button bell" label={t('notifications')}
    trigger={unread ? <BellDot size={20} aria-label={t('unread')} /> : <Bell size={20} aria-hidden />}>
    {(close) => <InboxFeed close={close} />}
  </Dropdown>
}
