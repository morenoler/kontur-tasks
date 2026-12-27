import { useState } from 'react'
import { Clock3, Pencil, Plus, Trash2 } from 'lucide-react'
import type { IssueDetail } from '../../../packages/contracts/src/types.js'
import type { Worklog } from '../../../packages/contracts/src/worklogs.js'
import { localMinute, instantValue } from './field-model'
import { failure } from './identity'
import { durationValue, secondsText } from './issue-model'
import { useLocale, useText } from './locale'
import { formatDate } from './projects'
import { Loading } from './frame'
import { Avatar, Cancel, Dialog, More, Problem, Submit } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import { worklogText } from './worklog-text'
import './styles/worklogs.css'

type Editor = { entry?: Worklog; remove?: boolean; issueVersion: number }
const listPath = (issue: IssueDetail) => '/issues/' + issue.id + '/worklogs'

function WorklogForm({
  issue,
  initial,
  current,
  close,
}: {
  issue: IssueDetail
  initial: Editor
  current?: Worklog
  close: () => void
}) {
  const t = useText(worklogText)
  const { locale } = useLocale()
  const { session } = useSite()
  const timezone = session.user.timezone
  const { entry, remove, issueVersion } = initial
  const duration = (seconds: number | null) => secondsText(seconds, locale) || t('unset')
  const [time, setTime] = useState(entry ? duration(entry.seconds) : '')
  const [initialStart] = useState(() => localMinute(entry?.started_at ?? new Date().toISOString(), timezone))
  const [started, setStarted] = useState(initialStart)
  const [note, setNote] = useState(entry?.note ?? '')
  const [mode, setMode] = useState('AUTO')
  const [remaining, setRemaining] = useState('')
  const [checked, setChecked] = useState(false)
  const [conflict, setConflict] = useState(false)
  const invalidate = useInvalidate()
  const refresh = () => invalidate('/issues/', '/home', '/search', '/boards/')
  const save = useCommand(async () => {
    await refresh()
    close()
  })
  const seconds = remove ? 0 : durationValue(time)
  const at = instantValue(started, timezone)
  const specified = durationValue(remaining)
  const baseline = conflict ? current : entry
  const missing = entry && !save.isPending && !current?.can_edit
  const badTime = !remove && (!seconds || seconds <= 0)
  const badRemaining = mode === 'SET' && (specified === null || !Number.isFinite(specified))
  const error = badTime ? 'badTime' : !remove && !at ? 'dateError' : badRemaining ? 'badRemaining' : null
  const applied = entry && !remove && seconds === entry.seconds ? baseline?.seconds : seconds
  const estimate =
    mode === 'SET'
      ? specified
      : mode === 'AUTO' && issue.remaining_seconds !== null
        ? Math.max(0, issue.remaining_seconds - (applied ?? 0) + (baseline?.seconds ?? 0))
        : issue.remaining_seconds
  const title = t(remove ? 'remove' : entry ? 'edit' : 'create')
  const submitText = conflict
    ? remove
      ? 'retryDelete'
      : 'retry'
    : remove
      ? 'delete'
      : entry
        ? 'save'
        : 'add'
  const onError = async (reason: unknown) => {
    if ([412, 404, 403].includes(failure(reason).status ?? 0)) {
      await refresh()
      if (failure(reason).status === 412) setConflict(true)
    }
  }
  function submit() {
    setChecked(true)
    if (missing || save.isPending || error) return
    const adjustment = { remaining_mode: mode, ...(mode === 'SET' ? { remaining_seconds: specified } : {}) }
    const path = entry ? '/worklogs/' + entry.id : listPath(issue)
    const version = entry ? baseline!.version : conflict ? issue.version : issueVersion
    if (remove) {
      const query = new URLSearchParams({ remaining_mode: mode })
      if (mode === 'SET') query.set('remaining_seconds', String(specified))
      save.mutate({ path: path + '?' + query, options: { method: 'DELETE', version } }, { onError })
      return
    }
    // Send only explicitly changed fields when editing. A concurrent note or
    // an unmodified start with sub-minute precision survives a duration edit.
    const fields = {
      ...(!entry || started !== initialStart ? { started_at: at } : {}),
      ...(!entry || seconds !== entry.seconds ? { seconds } : {}),
      ...(!entry || note !== (entry.note ?? '') ? { note: note.trim() || null } : {}),
    }
    if (entry && !Object.keys(fields).length) {
      if (mode === 'SET') Object.assign(fields, { seconds: baseline!.seconds })
      else {
        close()
        return
      }
    }
    save.mutate(
      { path, options: { method: entry ? 'PATCH' : 'POST', version, body: { ...fields, ...adjustment } } },
      { onError },
    )
  }
  return (
    <Dialog title={title} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {remove && entry ? (
          <>
            <strong>
              {entry.author.name} · {duration(entry.seconds)} ·{' '}
              {formatDate(entry.started_at, locale, timezone, true)}
            </strong>
            {entry.note && <div className="worklog-note">{entry.note}</div>}
            <p>{t('removeOne')}</p>
          </>
        ) : (
          <>
            <div className="worklog-inputs">
              <label className="field">
                {t('spent')}
                <input
                  className="control"
                  data-focus
                  required
                  aria-label={t('spent')}
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  aria-invalid={checked && badTime}
                />
              </label>
              <label className="field">
                {t('start')}
                <input
                  type="datetime-local"
                  className="control"
                  required
                  value={started}
                  onChange={(e) => setStarted(e.target.value)}
                  aria-invalid={checked && !at}
                />
              </label>
            </div>
            <div className="small muted">
              {t('duration')} · {timezone}
            </div>
            <label className="field">
              {t('description')}
              <textarea
                className="control"
                rows={2}
                maxLength={30000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
          </>
        )}
        <label className="field">
          {t('mode')}
          <select className="control" value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="AUTO">{t('automatic')}</option>
            <option value="KEEP">{t('keep')}</option>
            <option value="SET">{t('set')}</option>
          </select>
        </label>
        {mode === 'SET' && (
          <label className="field">
            {t('newEstimate')}
            <input
              required
              className="control"
              value={remaining}
              aria-invalid={checked && badRemaining}
              onChange={(e) => setRemaining(e.target.value)}
            />
          </label>
        )}
        {!error && (
          <div role="status" className="worklog-estimate">
            <Clock3 size={17} aria-hidden />
            {t('after')} <strong>{duration(estimate)}</strong>
          </div>
        )}
        {checked && error && (
          <div className="note error" role="alert">
            {t(error)}
          </div>
        )}
        {missing ? (
          <div role="alert" className="note error">
            {t('missing')}
          </div>
        ) : conflict ? (
          <div role="alert" className="note worklog-note">
            {current ? (
              <>
                {t('changed')} · {duration(current.seconds)} ·{' '}
                {formatDate(current.started_at, locale, timezone, true)}
                <br />
                {current.note}
              </>
            ) : (
              <>
                {t('changedIssue')} · {duration(issue.remaining_seconds)}
              </>
            )}
          </div>
        ) : (
          save.isError && <Problem reason={save.error} />
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!!missing} danger={!!remove}>
            {t(submitText)}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export function Worklogs({ issue }: { issue: IssueDetail }) {
  const t = useText(worklogText)
  const { locale } = useLocale()
  const { session } = useSite()
  const logs = usePages<Worklog>(listPath(issue))
  const [editor, setEditor] = useState<Editor>()
  return (
    <section className="worklogs" aria-label={t('title')}>
      <div className="worklog-toolbar">
        <div className="worklog-summary">
          <div>
            <div className="muted small">{t('spent')}</div>
            <strong data-testid="spent">{secondsText(issue.spent_seconds, locale)}</strong>
          </div>
          <div>
            <div className="muted small">{t('remaining')}</div>
            <strong data-testid="remaining">{secondsText(issue.remaining_seconds, locale) || '—'}</strong>
          </div>
        </div>
        {issue.permissions.includes('worklog.own') && (
          <button
            className="button secondary"
            type="button"
            onClick={() => setEditor({ issueVersion: issue.version })}
          >
            <Plus size={16} aria-hidden />
            {t('create')}
          </button>
        )}
      </div>
      {logs.isPending ? (
        <Loading />
      ) : logs.isError ? (
        <Problem reason={logs.error} retry={() => void logs.refetch()} />
      ) : (
        <>
          {!logs.items.length && <p className="muted small">{t('empty')}</p>}
          {logs.items.map((entry) => (
            <article className="worklog-entry" key={entry.id}>
              <Avatar id={entry.author.id} name={entry.author.name} size="tiny" />
              <div className="worklog-body">
                <div>
                  <strong>{entry.author.name}</strong> ·{' '}
                  <time dateTime={entry.started_at} className="muted small">
                    {formatDate(entry.started_at, locale, session.user.timezone, true)}
                  </time>
                </div>
                {entry.note && <div className="worklog-note">{entry.note}</div>}
              </div>
              <strong className="worklog-duration">{secondsText(entry.seconds, locale)}</strong>
              {entry.can_edit && (
                <div className="worklog-actions">
                  <button
                    type="button"
                    className="icon-button"
                    title={t('edit')}
                    aria-label={t('edit')}
                    onClick={() => setEditor({ entry, issueVersion: issue.version })}
                  >
                    <Pencil size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    title={t('remove')}
                    aria-label={t('remove')}
                    onClick={() => setEditor({ entry, remove: true, issueVersion: issue.version })}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              )}
            </article>
          ))}
          <More list={logs} />
        </>
      )}
      {editor && (
        <WorklogForm
          issue={issue}
          initial={editor}
          current={logs.items.find((row) => row.id === editor.entry?.id)}
          close={() => setEditor(undefined)}
        />
      )}
    </section>
  )
}
