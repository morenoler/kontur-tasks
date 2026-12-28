import { Bell, BellOff, Check, Mail, RefreshCw, Send } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { Goal, GoalNotice, GoalUpdate, GoalUpdateInput } from '../../../packages/contracts/src/goals.js'
import { useText, useLocale } from './locale'
import { goalText } from './goal-text'
import { numberInput } from './goal-model'
import { useGoalMembers } from './goal-data'
import { GoalFooter, NumberField, StateField } from './GoalFields'
import { LinkedItems } from './GoalLinks'
import { Loading } from './frame'
import { Avatar, Blank, Dialog, More, Problem, requireConfirmation } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'

export function Subscribe({ goal }: { goal: Goal }) {
  const t = useText(goalText)
  const invalidate = useInvalidate()
  const save = useCommand(async () => {
    await invalidate('/goals')
  })
  const Icon = goal.subscribed ? BellOff : Bell
  return (
    <>
      <button
        className="button"
        type="button"
        disabled={save.isPending}
        onClick={() =>
          save.mutate({
            path: '/goals/' + goal.id + '/subscription',
            options: { method: 'PUT', body: { subscribed: !goal.subscribed } },
          })
        }
      >
        <Icon size={16} aria-hidden />
        {t(goal.subscribed ? 'unsubscribe' : 'subscribe')}
      </button>
      {save.error && <Problem reason={save.error} />}
    </>
  )
}
function UpdateEditor({ goal, close }: { goal: Goal; close: () => void }) {
  const t = useText(goalText)
  const { notify } = useSite()
  const invalidate = useInvalidate()
  const [state, choose] = useState(goal.state)
  const [current, enter] = useState(String(goal.current ?? ''))
  const [body, write] = useState('')
  const save = useCommand<GoalUpdate>(async () => {
    await invalidate('/goals', '/goal-updates')
    close()
    notify(t('posted'))
  })
  const value = numberInput(current)
  const ready = !!body.trim() && (!goal.unit || value !== null)
  const post: GoalUpdateInput = { body: body.trim(), state, ...(goal.unit ? { current: value } : {}) }
  return (
    <Dialog size="regular" title={t('post')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form goal-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (ready)
            save.mutate({
              path: '/goals/' + goal.id + '/updates',
              options: { method: 'POST', version: goal.version, body: post },
            })
        }}
      >
        <p className="muted small">{t('postHint')}</p>
        <label className="field">
          {t('body')}
          <textarea
            className="control"
            required
            data-focus
            rows={5}
            value={body}
            onChange={(e) => write(e.target.value)}
            maxLength={8000}
          />
        </label>
        <div className="goal-fields">
          <StateField value={state} set={choose} />
          {goal.unit && (
            <div>
              <NumberField name="current" value={current} set={enter} />
              <span className="muted small">{goal.unit}</span>
            </div>
          )}
        </div>
        <GoalFooter close={close} save={save} ready={ready} label={t('publish')} />
      </form>
    </Dialog>
  )
}
function NoticeMark({ notice }: { notice: GoalNotice }) {
  const t = useText(goalText)
  const invalidate = useInvalidate()
  const save = useCommand(async () => {
    await invalidate('/goal-updates')
  })
  const Icon = notice.read ? Mail : Check
  return (
    <>
      <button
        className="button compact"
        type="button"
        disabled={save.isPending}
        onClick={() =>
          save.mutate({
            path: '/goal-updates/' + notice.id,
            options: { method: 'PATCH', version: notice.version, body: { read: !notice.read } },
          })
        }
      >
        <Icon size={15} aria-hidden />
        {t(notice.read ? 'unread' : 'read')}
      </button>
      {save.error && <Problem reason={save.error} />}
    </>
  )
}
function UpdateItem({ entry, name, notice }: { entry: GoalUpdate; name?: string; notice?: GoalNotice }) {
  const t = useText(goalText)
  const { locale } = useLocale()
  const {
    path,
    session: { user },
  } = useSite()
  const date = new Date(entry.created_at).toLocaleString(locale, {
    timeZone: user.timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  return (
    <article className={'goal-update' + (notice && !notice.read ? ' is-new' : '')}>
      <header className="goal-line">
        <div className="goal-byline">
          <Avatar name={name ?? '?'} id={entry.author_id} />
          <div>
            <b>{name ?? t('missingUser')}</b>
            <time className="muted small" dateTime={entry.created_at}>
              {date}
            </time>
          </div>
        </div>
        <div className="goal-actions">
          {notice && !notice.read && <span className="goal-badge">{t('new')}</span>}
          <span className={'goal-state ' + entry.state}>{t(entry.state)}</span>
          {entry.current != null && (
            <span className="small">
              {t('current')} · {entry.current.toLocaleString(locale, { maximumSignificantDigits: 15 })}
            </span>
          )}
        </div>
      </header>
      <p className="goal-copy">{entry.body}</p>
      {!!entry.links.length && <LinkedItems links={entry.links} />}
      {notice && (
        <footer className="goal-line">
          <Link to={path('/goals/' + entry.goal_id)}>{t('openGoal')}</Link>
          <NoticeMark notice={notice} />
        </footer>
      )}
    </article>
  )
}
export function GoalUpdates({ goal }: { goal: Goal }) {
  const t = useText(goalText)
  const [open, edit] = useState<Goal | null>(null)
  const updates = usePages<GoalUpdate>('/goals/' + goal.id + '/updates')
  const members = useGoalMembers()
  return (
    <section className="goal-history">
      <div className="goal-line">
        <h2>{t('updates')}</h2>
        {goal.can_edit && (
          <button type="button" className="button primary" onClick={() => edit(goal)}>
            <Send size={16} aria-hidden />
            {t('post')}
          </button>
        )}
      </div>
      {updates.isPending ? (
        <Loading />
      ) : updates.isError ? (
        <Problem reason={updates.error} retry={() => void updates.refetch()} />
      ) : updates.items.length ? (
        updates.items.map((entry) => (
          <UpdateItem key={entry.id} entry={entry} name={members.name(entry.author_id)} />
        ))
      ) : (
        <p className="small muted">{t('noUpdates')}</p>
      )}
      <More list={updates} />
      {open && goal.can_edit && <UpdateEditor goal={open} close={() => edit(null)} />}
    </section>
  )
}
export function GoalInbox() {
  const t = useText(goalText)
  const [unread, filter] = useState(false)
  const notices = usePages<GoalNotice>('/goal-updates?unread_only=' + String(unread), true, () => 60000)
  const members = useGoalMembers()
  return (
    <>
      <div className="goal-line">
        <h1>{t('inbox')}</h1>
        <div className="goal-actions">
          <label className="goal-check">
            <input type="checkbox" checked={unread} onChange={(e) => filter(e.target.checked)} />
            {t('unreadOnly')}
          </label>
          <button
            className="button"
            type="button"
            disabled={notices.isFetching}
            onClick={() => void notices.refetch()}
          >
            <RefreshCw size={15} aria-hidden />
            {t('refresh')}
          </button>
        </div>
      </div>
      {notices.isPending ? (
        <Loading />
      ) : notices.isError ? (
        <Problem reason={notices.error} retry={() => void notices.refetch()} />
      ) : notices.items.length ? (
        notices.items.map((item) => (
          <UpdateItem
            key={item.id}
            entry={item.update}
            name={members.name(item.update.author_id)}
            notice={item}
          />
        ))
      ) : (
        <Blank title={t('noInbox')} icon={Bell} hint={t('inboxHint')} />
      )}
      <More list={notices} />
      <More list={members} />
    </>
  )
}
