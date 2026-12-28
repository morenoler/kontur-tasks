import { Temporal } from '@js-temporal/polyfill'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type {
  SprintPreview,
  SprintRef,
  SprintResult,
  SprintSummary,
} from '../../../packages/contracts/src/sprints.js'
import { Loading } from './frame'
import { failure } from './identity'
import { useText } from './locale'
import { sprintText } from './sprint-text'
import { Cancel, Dialog, Problem, Submit } from './ui'
import { useCommand, useSite } from './work-context'
import type { BoardCard } from './read-models'

export type SprintEditor = { action: 'plan' } | { action: 'start' | 'edit' | 'finish'; sprint: SprintSummary }
interface FormProps {
  close: () => void
  saved: (select?: string) => Promise<void>
}

function dateField(value: string | null | undefined, zone: string) {
  if (!value) return ''
  return Temporal.Instant.from(value)
    .toZonedDateTimeISO(zone)
    .toPlainDateTime()
    .toString({ smallestUnit: 'minute' })
}
function instant(value: string, zone: string) {
  return value
    ? Temporal.PlainDateTime.from(value)
        .toZonedDateTime(zone, { disambiguation: 'reject' })
        .toInstant()
        .toString()
    : null
}

export function SprintForm({
  boardId,
  editor,
  close,
  saved,
}: FormProps & { boardId: string; editor: SprintEditor }) {
  const t = useText(sprintText)
  const { session } = useSite()
  const zone = session.user.timezone
  const starting = editor.action === 'start'
  const initial = editor.action === 'plan' ? undefined : editor.sprint
  const [name, setName] = useState(initial?.name ?? '')
  const [goal, setGoal] = useState(initial?.goal ?? '')
  const [begin, setBegin] = useState(dateField(initial?.starts_at, zone))
  const [end, setEnd] = useState(dateField(initial?.ends_at, zone))
  const [invalid, setInvalid] = useState(false)
  const save = useCommand<SprintRef>((result) => saved(starting ? result.id : undefined))
  const active = initial?.state === 'ACTIVE'
  function submit() {
    if (save.isPending) return
    let starts_at, ends_at
    try {
      starts_at = active ? initial.starts_at : instant(begin, zone)
      ends_at = instant(end, zone)
    } catch {
      setInvalid(true)
      return
    }
    if (
      !!starts_at !== !!ends_at ||
      (starting && !starts_at) ||
      (starts_at && ends_at && Date.parse(starts_at) >= Date.parse(ends_at))
    ) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    const dates = { starts_at, ends_at }
    const changes = active ? { goal, ends_at } : { name, goal, ...dates }
    save.mutate({
      path: initial ? '/sprints/' + initial.id + (starting ? '/start' : '') : '/sprints',
      options: {
        method: initial && !starting ? 'PATCH' : 'POST',
        version: initial?.version,
        body: starting ? dates : initial ? changes : { ...changes, board_id: boardId },
      },
    })
  }
  return (
    <Dialog title={t(editor.action)} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {starting ? (
          <strong>{name}</strong>
        ) : (
          <>
            <label className="field">
              {t('name')}
              <input
                className="control"
                value={name}
                required
                maxLength={120}
                data-focus
                disabled={active}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field">
              {t('goal')}
              <textarea
                className="control"
                value={goal}
                rows={3}
                maxLength={4000}
                onChange={(e) => setGoal(e.target.value)}
              />
            </label>
          </>
        )}
        <p className="muted small">
          {zone}
          {!starting && !active ? ' · ' + t('createHint') : ''}
        </p>
        <div className="grid-pair sprint-dates">
          <label className="field">
            {t('begin')}
            <input
              className="control"
              type="datetime-local"
              required={starting || !!end}
              disabled={active}
              value={begin}
              onChange={(e) => setBegin(e.target.value)}
            />
          </label>
          <label className="field">
            {t('end')}
            <input
              className="control"
              type="datetime-local"
              required={starting || !!begin}
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
        </div>
        {invalid && (
          <div className="note error" role="alert">
            {t('invalidDates')}
          </div>
        )}
        {save.isError &&
          (starting && failure(save.error).status === 409 ? (
            <div className="note error" role="alert">
              {t('concurrent')}
            </div>
          ) : (
            <Problem reason={save.error} />
          ))}
        <footer className="dialog-actions">
          <Cancel disabled={save.isPending} onClick={close} />
          <Submit busy={save.isPending} disabled={!name.trim()}>
            {t(starting ? 'confirmStart' : initial ? 'save' : 'create')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

export function PlacementForm({
  issue,
  open,
  close,
  saved,
}: FormProps & { issue: BoardCard; open: SprintSummary[] }) {
  const t = useText(sprintText)
  const [to, setTo] = useState('')
  const source = open.find((s) => s.id === issue.sprint_id)
  const target = open.find((s) => s.id === to)
  const save = useCommand(() => saved())
  const missing = !!issue.sprint_id && !source
  const destination = target ?? source
  function submit() {
    if (!destination || missing || save.isPending || !to || (to !== 'BACKLOG' && !target)) return
    save.mutate({
      path: '/sprints/' + destination.id + '/members',
      options: {
        method: 'PUT',
        version: destination.version,
        body: {
          add_ids: target ? [issue.id] : [],
          remove_ids: target ? [] : [issue.id],
          ...(target && source && { from_sprint_id: source.id, from_version: source.version }),
        },
      },
    })
  }
  return (
    <Dialog title={t('placement') + ' · ' + issue.key} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <strong>{issue.summary}</strong>
        <p className="muted">{source?.name ?? t('backlog')}</p>
        <label className="field">
          {t('destination')}
          <select className="control" required data-focus value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">{t('choose')}</option>
            {source && <option value="BACKLOG">{t('backlog')}</option>}
            {issue.status.category !== 'DONE' &&
              open
                .filter((s) => s.id !== source?.id)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {t(s.state)}
                  </option>
                ))}
          </select>
        </label>
        {missing && (
          <p className="note" role="alert">
            {t('stale')}
          </p>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel disabled={save.isPending} onClick={close} />
          <Submit disabled={!to || missing} busy={save.isPending}>
            {t('move')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

export function FinishForm({
  sprint,
  planned,
  close,
  saved,
}: FormProps & { sprint: SprintSummary; planned: SprintSummary[] }) {
  const t = useText(sprintText)
  const { key, api } = useSite()
  const url = '/sprints/' + sprint.id
  // Keep the exact reviewed snapshot until the user requests a fresh preview.
  const preview = useQuery({
    queryKey: [...key, 'sprint-preview', sprint.id],
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) => api.request<SprintPreview>(url + '/completion', { signal }),
  })
  const [destination, setDestination] = useState('BACKLOG')
  const [name, setName] = useState('')
  const [goal, setGoal] = useState('')
  const save = useCommand<SprintResult>((result) => saved(result.destination?.id ?? 'BACKLOG'))
  const plan = preview.data
  const stale = save.isError && [409, 412].includes(failure(save.error).status ?? 0)
  const target = planned.find((s) => s.id === destination)
  const busy = save.isPending || preview.isFetching
  const remaining = !!plan?.remaining.length
  const disabled =
    !plan ||
    plan.blockers.length > 0 ||
    busy ||
    stale ||
    preview.isError ||
    (remaining && (destination === 'NEW' ? !name.trim() : destination !== 'BACKLOG' && !target))
  function submit() {
    if (!plan || disabled) return
    const body = {
      preview_token: plan.preview_token,
      destination:
        !remaining || destination === 'BACKLOG'
          ? { kind: 'BACKLOG' }
          : destination === 'NEW'
            ? { kind: 'NEW', name, goal }
            : { kind: 'PLANNED', id: target!.id, version: target!.version },
    }
    save.mutate({ path: url + '/complete', options: { method: 'POST', version: plan.sprint.version, body } })
  }
  function refresh() {
    save.reset()
    void preview.refetch()
  }
  return (
    <Dialog title={t('finish')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <strong>{plan?.sprint.name ?? sprint.name}</strong>
        {preview.isPending && <Loading />}
        {preview.isError && <Problem reason={preview.error} retry={refresh} />}
        {plan && !preview.isError && (
          <>
            {(['done', 'remaining', 'blockers'] as const).map((kind) => (
              <section className="sprint-review" key={kind}>
                <h3>
                  {t(kind)} · {plan[kind].length}
                </h3>
                {!!plan[kind].length && (
                  <ul>
                    {plan[kind].map((issue) => (
                      <li key={issue.id}>
                        {issue.key} · {issue.summary}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
            {plan.blockers.length > 0 && (
              <div className="note" role="alert">
                {t('blocked')}
              </div>
            )}
            {remaining && (
              <label className="field">
                {t('remainingWork')}
                <select
                  className="control"
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                >
                  <option value="BACKLOG">{t('backlog')}</option>
                  <option value="NEW">{t('next')}</option>
                  {planned.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {remaining && destination === 'NEW' && (
              <>
                <label className="field">
                  {t('name')}
                  <input
                    required
                    className="control"
                    maxLength={120}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label className="field">
                  {t('goal')}
                  <textarea
                    className="control"
                    rows={2}
                    maxLength={4000}
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                  />
                </label>
              </>
            )}
          </>
        )}
        {stale ? (
          <div className="note" role="alert">
            {t('stale')}
          </div>
        ) : (
          save.isError && <Problem reason={save.error} />
        )}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <button type="button" className="button" onClick={refresh} disabled={busy}>
            {t('refresh')}
          </button>
          <Submit busy={save.isPending} disabled={disabled}>
            {t('confirm')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
