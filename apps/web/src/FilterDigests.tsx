import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowUpRight, CalendarClock, ChevronRight, Inbox, Trash2 } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import type {
  Subscription,
  FilterGrant,
  FilterDigest,
  DigestDetails,
} from '../../../packages/contracts/src/search.js'
import type { Member } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { failure } from './identity'
import { useLocale, useText } from './locale'
import { knownTimezone, canReadTeam } from './organization'
import type { SavedFilter } from './read-models'
import { subscriptionText } from './subscription-text'
import { Blank, Dialog, More, Problem, Submit } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import './styles/filter-digests.css'

const days = [1, 2, 3, 4, 5, 6, 7]
const fmt = (iso: string, locale: string, timeZone: string) =>
  new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone })
function weekday(day: number, locale: string) {
  return new Date(Date.UTC(2026, 0, 4 + day)).toLocaleDateString(locale, {
    weekday: 'short',
    timeZone: 'UTC',
  })
}
export function Schedules({ filter, close }: { filter: SavedFilter; close: () => void }) {
  const t = useText(subscriptionText)
  const { locale } = useLocale()
  const { session, tenant, notify } = useSite()
  const invalidate = useInvalidate()
  const owner = filter.role === 'OWNER'
  const root = '/filters/' + filter.id
  const list = usePages<Subscription>(root + '/subscriptions')
  const access = usePages<FilterGrant>(root + '/grants?limit=100', owner)
  const team = usePages<Member>('/members?limit=100', owner && canReadTeam(tenant.role))
  const names = new Map(team.items.map((m) => [m.user_id, m.name]))
  names.set(session.user.id, t('me'))
  const [recipient, setRecipient] = useState(session.user.id)
  const [confirm, setConfirm] = useState<string>()
  const [time, setTime] = useState('09:00')
  const [timezone, setZone] = useState(session.user.timezone)
  const [weekdays, setDays] = useState(days.slice(0, 5))
  const [sendEmpty, setEmpty] = useState(false)
  const zones = useMemo(
    () => Array.from(new Set(['UTC', session.user.timezone, ...Intl.supportedValuesOf('timeZone')])),
    [session.user.timezone],
  )
  const zoneId = useId()
  const save = useCommand<Subscription>(async () => {
    await invalidate(root + '/subscriptions')
    notify(t('created'))
  })
  const stop = useCommand(async () => {
    setConfirm(undefined)
    await invalidate(root + '/subscriptions', '/filter-digests')
    notify(t('cancelled'))
  })
  const busy = save.isPending || stop.isPending
  const validZone = knownTimezone(timezone.trim())
  const canAdd = !busy && validZone && !!time && !!weekdays.length
  return (
    <Dialog title={t('subscriptions') + ' · ' + filter.name} onClose={close} busy={busy}>
      <div className="dialog-form schedules">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <Problem reason={list.error} retry={() => void list.refetch()} />
        ) : (
          <>
            {!list.items.length && <p className="muted">{t('empty')}</p>}
            {list.items.map((item) => (
              <div className="schedule-card" key={item.id}>
                <CalendarClock aria-hidden size={18} />
                <div>
                  <strong>
                    {names.get(item.recipient_id) ?? item.recipient_id} · {item.schedule.time}
                  </strong>
                  <span>
                    {item.schedule.weekdays.length === 7
                      ? t('daily')
                      : item.schedule.weekdays.map((d) => weekday(d, locale)).join(', ')}{' '}
                    · {item.timezone}
                  </span>
                  <span className="muted">
                    {t('next')} · {fmt(item.next_at, locale, item.timezone)}
                  </span>
                  {item.send_empty && <span className="muted">{t('sendEmpty')}</span>}
                </div>
                <button
                  type="button"
                  className="icon-button"
                  title={t('cancel')}
                  aria-label={t('cancel')}
                  disabled={busy}
                  onClick={() => setConfirm(item.id)}
                >
                  <Trash2 size={16} aria-hidden />
                </button>
                {confirm === item.id && (
                  <div className="schedule-confirm">
                    <button
                      className="button compact"
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirm(undefined)}
                    >
                      {t('keep')}
                    </button>
                    <button
                      type="button"
                      className="button compact danger"
                      disabled={busy}
                      onClick={() =>
                        stop.mutate({
                          path: '/subscriptions/' + item.id,
                          options: { method: 'DELETE', version: item.version },
                        })
                      }
                    >
                      {t('confirm')}
                    </button>
                  </div>
                )}
              </div>
            ))}
            {stop.isError && <Problem reason={stop.error} retry={() => void list.refetch()} />}
            <More list={list} />
          </>
        )}
        <form
          className="dialog-form schedule-create"
          onSubmit={(e) => {
            e.preventDefault()
            if (!canAdd) return
            save.mutate({
              path: root + '/subscriptions',
              options: {
                method: 'POST',
                body: {
                  recipient_id: recipient,
                  schedule: { time, weekdays },
                  timezone: timezone.trim(),
                  send_empty: sendEmpty,
                },
              },
            })
          }}
        >
          <strong>{t('newSchedule')}</strong>
          {owner && (
            <>
              <label className="field">
                {t('recipient')}
                <select className="control" value={recipient} onChange={(e) => setRecipient(e.target.value)}>
                  <option value={session.user.id}>{t('me')}</option>
                  {access.items.map(({ subject_id }) => (
                    <option key={subject_id} value={subject_id}>
                      {names.get(subject_id) ?? subject_id}
                    </option>
                  ))}
                </select>
              </label>
              {access.isError && <Problem reason={access.error} retry={() => void access.refetch()} />}
              <More list={access} />
              <More list={team} />
            </>
          )}
          <div role="group" aria-label={t('days')} className="schedule-days">
            <div className="day-preset">
              <strong>{t('days')}</strong>
              <button type="button" onClick={() => setDays(days.slice(0, 5))}>
                {t('weekdays')}
              </button>
              <button type="button" onClick={() => setDays(days)}>
                {t('daily')}
              </button>
            </div>
            {days.map((day) => (
              <button
                type="button"
                key={day}
                aria-pressed={weekdays.includes(day)}
                onClick={() =>
                  setDays((prev) =>
                    prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort(),
                  )
                }
              >
                {weekday(day, locale)}
              </button>
            ))}
          </div>
          <div className="schedule-zone">
            <label className="field">
              {t('time')}
              <input
                className="control"
                type="time"
                value={time}
                required
                onChange={(e) => setTime(e.target.value)}
              />
            </label>
            <label className="field">
              {t('zone')}
              <input
                className="control"
                list={zoneId}
                value={timezone}
                required
                onChange={(e) => setZone(e.target.value)}
                aria-invalid={!validZone}
              />
            </label>
            <datalist id={zoneId}>
              {zones.map((zone) => (
                <option value={zone} key={zone} />
              ))}
            </datalist>
          </div>
          <label className="check">
            <input type="checkbox" checked={sendEmpty} onChange={(e) => setEmpty(e.target.checked)} />
            {t('sendEmpty')}
          </label>
          <p className="muted">{t('info')}</p>
          {save.isError &&
            (failure(save.error).status === 409 ? (
              <p role="alert">{t('duplicate')}</p>
            ) : (
              <Problem reason={save.error} />
            ))}
          <div className="dialog-actions">
            <Submit busy={save.isPending} disabled={!canAdd}>
              {t('schedule')}
            </Submit>
          </div>
        </form>
      </div>
    </Dialog>
  )
}

function InboxContents({ close }: { close: () => void }) {
  const t = useText(subscriptionText)
  const { locale } = useLocale()
  const { path, api, key } = useSite()
  const list = usePages<FilterDigest>('/filter-digests?limit=20')
  const [selected, select] = useState<string>()
  const resource = '/filter-digests/' + (selected ?? '')
  const detail = useQuery({
    queryKey: [...key, resource],
    queryFn: ({ signal }) => api.request<DigestDetails>(resource, { signal }),
    enabled: !!selected,
  })
  const row = detail.data
  return (
    <Dialog title={t('digests')} onClose={close}>
      <div className="dialog-form filter-digests">
        {!selected ? (
          list.isPending ? (
            <Loading />
          ) : list.isError ? (
            <Problem reason={list.error} retry={() => void list.refetch()} />
          ) : list.items.length ? (
            <>
              {list.items.map((item) => (
                <button type="button" className="digest-entry" key={item.id} onClick={() => select(item.id)}>
                  <span>
                    <strong>{item.filter_name}</strong>
                    <span className="muted">
                      {fmt(item.scheduled_at, locale, item.timezone)} · {item.timezone}
                    </span>
                  </span>
                  <ChevronRight size={17} aria-hidden />
                </button>
              ))}
              <More list={list} />
            </>
          ) : (
            <Blank title={t('emptyInbox')} icon={Inbox} hint={t('guidance')} />
          )
        ) : (
          <>
            <button className="button compact back-digests" type="button" onClick={() => select(undefined)}>
              <ArrowLeft size={15} aria-hidden />
              {t('back')}
            </button>
            {detail.isError ? (
              <Problem reason={detail.error} retry={() => void detail.refetch()} />
            ) : !row ? (
              <Loading />
            ) : (
              <>
                <div className="digest-heading">
                  <strong>{row.filter_name}</strong>
                  <span className="muted">
                    {fmt(row.scheduled_at, locale, row.timezone)} · {row.timezone}
                  </span>
                  <Link onClick={close} to={path('/search?filter_id=' + row.filter_id)}>
                    {t('full')} <ArrowUpRight size={14} aria-hidden />
                  </Link>
                </div>
                {row.issues.length === 200 && <strong>{t('first')}</strong>}
                {!row.issues.length ? (
                  <p className="muted">{t('noResults')}</p>
                ) : (
                  <ol className="digest-issues">
                    {row.issues.map((i) => (
                      <li key={i.id}>
                        <Link to={path('/i/' + i.key)} onClick={close}>
                          <span className="issue-key">{i.key}</span>
                          <span>{i.summary}</span>
                        </Link>
                      </li>
                    ))}
                  </ol>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
export function DigestInbox() {
  const [open, setOpen] = useState(false)
  const t = useText(subscriptionText)
  return (
    <>
      <button
        type="button"
        className="button compact digest-trigger"
        onClick={() => setOpen(true)}
        title={t('digests')}
        aria-label={t('digests')}
      >
        <Inbox aria-hidden size={16} />
        <span>{t('digests')}</span>
      </button>
      {open && <InboxContents close={() => setOpen(false)} />}
    </>
  )
}
