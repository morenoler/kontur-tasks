import { useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type {
  Incident,
  IncidentActionInput,
  IncidentReview,
} from '../../../packages/contracts/src/ops-incidents.js'
import type { QueueRequest, ServiceQueue } from '../../../packages/contracts/src/service-queues.js'
import { incidentText } from './ops-incident-text'
import { canCloseIncident, publication } from './ops-incidents'
import { common, useText } from './locale'
import { useCommand, useDebounced, useInvalidate, usePages, useSite } from './work-context'
import { CheckField, InputField, SelectField, toggled } from './service-common'
import { Dialog, Cancel, More, Submit, Problem, requireConfirmation } from './ui'
import { OpsDateField, useWallTime, Zone } from './OpsDateField'
import { Loading } from './frame'

export type IncidentForm = 'review' | 'requests' | 'updates' | 'actions' | 'close'
type Props = { incident: Incident; project: ProjectDetail; close: () => void }
type Method = IncidentForm | 'ack' | 'recover'
type ActionProps = Pick<Props, 'incident' | 'close'>

export function useIncidentAction(incident: Incident, close?: () => void) {
  const refresh = useInvalidate()
  const { key } = useSite()
  const cache = useQueryClient()
  const save = useCommand<Incident>(async (result) => {
    const path = '/ops/incidents/' + incident.id
    // The command returns a complete, authorized record. Reflect its version
    // immediately without waiting for the queues and escalation log to refresh.
    const active = { queryKey: [...key, path], exact: true, type: 'active' as const }
    await cache.cancelQueries(active)
    cache.setQueriesData<Incident>(active, (previous) =>
      previous && previous.version <= result.version ? result : previous,
    )
    void refresh(
      path,
      '/ops/services/' + incident.service_id + '/workspace',
      '/issues',
      '/service/requests',
      '/service/queues',
    )
    close?.()
  })
  function send(command: Method, body: object = {}) {
    if (save.isPending || !incident.can_respond || incident.state === 'CLOSED') return
    save.mutate({
      path: '/ops/incidents/' + incident.id + '/' + command,
      options: { method: command === 'review' ? 'PUT' : 'POST', version: incident.version, body },
    })
  }
  return { ...save, send }
}
type Command = ReturnType<typeof useIncidentAction>
function Editor({
  title,
  send,
  save,
  ready,
  submit,
  children,
  close,
  confirm = false,
}: {
  title: string
  send: string
  save: Command
  ready: boolean
  submit: () => void
  children: ReactNode
  close: () => void
  confirm?: boolean
}) {
  return (
    <Dialog title={title} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onKeyDown={confirm ? requireConfirmation : undefined}
        onSubmit={(e) => {
          e.preventDefault()
          if (ready && !save.isPending) submit()
        }}
      >
        {children}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel disabled={save.isPending} onClick={close} />
          <Submit busy={save.isPending} disabled={!ready}>
            {send}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

function Review({ incident, close }: ActionProps) {
  const t = useText(incidentText),
    base = useText(common)
  const save = useIncidentAction(incident, close)
  const [timeline, setTimeline] = useState(incident.review.timeline)
  const [lessons, setLessons] = useState(incident.review.lessons)
  const [reason, setReason] = useState(incident.actions.length ? '' : incident.review.no_actions_reason)
  const body: IncidentReview = {
    timeline: timeline.trim(),
    lessons: lessons.trim(),
    no_actions_reason: reason.trim(),
  }
  return (
    <Editor
      title={t('review')}
      send={base('save')}
      save={save}
      close={close}
      ready={JSON.stringify(body) !== JSON.stringify(incident.review)}
      submit={() => save.send('review', body)}
    >
      <label className="field">
        {t('reviewTimeline')}
        <textarea
          className="control"
          rows={4}
          maxLength={8000}
          value={timeline}
          data-focus
          onChange={(e) => setTimeline(e.target.value)}
        />
      </label>
      <label className="field">
        {t('lessons')}
        <textarea
          className="control"
          rows={4}
          maxLength={8000}
          value={lessons}
          onChange={(e) => setLessons(e.target.value)}
        />
      </label>
      {incident.actions.length ? (
        <p className="field-hint">{t('onlyOne')}</p>
      ) : (
        <label className="field">
          {t('noActions')}
          <textarea
            className="control"
            rows={2}
            maxLength={8000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
      )}
      {(incident.severity === 'SEV1' || incident.severity === 'SEV2') && (
        <p className="field-hint">{t('requiredReview')}</p>
      )}
    </Editor>
  )
}

function Action({ incident, project, close }: Props) {
  const t = useText(incidentText)
  const save = useIncidentAction(incident, close)
  const [summary, setSummary] = useState('')
  const [person, setPerson] = useState('')
  const [due, setDue] = useState('')
  const members = project.members.filter((row) => row.assignable)
  const body: IncidentActionInput = { summary: summary.trim(), owner_id: person, due_date: due }
  return (
    <Editor
      title={t('newAction')}
      send={t('create')}
      save={save}
      close={close}
      ready={!!body.summary && !!due && members.some((row) => row.id === person)}
      submit={() => save.send('actions', body)}
    >
      <p className="field-hint">{t('actionHint')}</p>
      <InputField
        label={t('actionSummary')}
        value={summary}
        onChange={setSummary}
        required
        maxLength={255}
        focus
      />
      <SelectField label={t('actionOwner')} required value={person} onChange={setPerson}>
        <option value="">{t('formPick')}</option>
        {members.map((row) => (
          <option key={row.id} value={row.id}>
            {row.name}
          </option>
        ))}
      </SelectField>
      <InputField label={t('actionDeadline')} value={due} onChange={setDue} type="date" required />
    </Editor>
  )
}

function NotifyCustomers({ incident, close }: ActionProps) {
  const t = useText(incidentText)
  const { session } = useSite()
  const save = useIncidentAction(incident, close)
  const [impact, setImpact] = useState('')
  const [zone, setZone] = useState(session.user.timezone)
  const moment = useWallTime(zone)
  const [ids, setIds] = useState<string[]>([])
  const [confirmed, confirm] = useState(false)
  const [opened] = useState(() => Date.now())
  const allowed = incident.requests.map((row) => row.id)
  const ready = !!publication(impact, moment.utc, ids, allowed, confirmed, opened)
  const [expired, mark] = useState(false)
  return (
    <Editor
      title={t('update')}
      send={t('send')}
      save={save}
      close={close}
      confirm
      ready={ready}
      submit={() => {
        const body = publication(impact, moment.utc, ids, allowed, confirmed, Date.now())
        if (body) save.send('updates', body)
        else mark(true)
      }}
    >
      <div
        className="svc-stack"
        onChange={() => {
          confirm(false)
          mark(false)
        }}
      >
        <label className="field">
          {t('impact')}
          <textarea
            className="control"
            rows={4}
            maxLength={2000}
            value={impact}
            data-focus
            required
            onChange={(e) => setImpact(e.target.value)}
          />
        </label>
        <Zone value={zone} onChange={setZone} />
        <OpsDateField field={moment} label={t('next')} />
        <p
          className={
            expired || (moment.utc && Date.parse(moment.utc) <= opened) ? 'ops-warning' : 'field-hint'
          }
        >
          {t('nextHint')}
        </p>
        <fieldset className="svc-group">
          <legend>
            {t('requests')} · {ids.length}/100
          </legend>
          {incident.requests.map((row) => (
            <CheckField
              key={row.id}
              label={row.key + ' · ' + row.summary}
              checked={ids.includes(row.id)}
              disabled={ids.length >= 100 && !ids.includes(row.id)}
              onChange={() => setIds(toggled(ids, row.id))}
            />
          ))}
        </fieldset>
      </div>
      <CheckField label={t('confirm')} checked={confirmed} onChange={confirm} />
    </Editor>
  )
}

function LinkRequest({ incident, project, close }: Props) {
  const t = useText(incidentText)
  const save = useIncidentAction(incident, close)
  const [text, setText] = useState('')
  const [selected, select] = useState('')
  const q = useDebounced(text.trim())
  const queues = usePages<ServiceQueue>('/service/queues?project_id=' + project.id + '&limit=100')
  const queue = queues.items.find((row) => row.is_default)
  const choices = usePages<QueueRequest>(
    '/service/queues/' + queue?.id + '/requests?limit=50&q=' + encodeURIComponent(q),
    !!queue && queues.isSuccess,
  )
  const available = choices.items.filter((row) => !incident.requests.some((item) => item.id === row.id))
  const ready =
    !!queue &&
    choices.isSuccess &&
    queues.isSuccess &&
    available.some((row) => row.id === selected) &&
    q === text.trim()
  return (
    <Editor
      title={t('linkRequest')}
      send={t('link')}
      save={save}
      close={close}
      ready={ready}
      submit={() => save.send('requests', { request_id: selected })}
    >
      <p className="field-hint">{t('linkHint')}</p>
      <InputField
        label={t('requestSearch')}
        type="search"
        value={text}
        onChange={(v) => {
          select('')
          setText(v)
        }}
        maxLength={255}
        focus
      />
      {queues.isError ? (
        <Problem reason={queues.error} retry={() => void queues.refetch()} />
      ) : queues.isPending ? (
        <Loading />
      ) : !queue ? (
        <>
          <p>{t('noRequests')}</p>
          <More list={queues} />
        </>
      ) : choices.isError ? (
        <Problem reason={choices.error} retry={() => void choices.refetch()} />
      ) : choices.isPending || q !== text.trim() ? (
        <Loading />
      ) : (
        <>
          {available.length ? (
            <fieldset className="svc-group">
              <legend>{t('requests')}</legend>
              {available.map((row) => (
                <label key={row.id} className="svc-check">
                  <input
                    name="request"
                    type="radio"
                    checked={selected === row.id}
                    onChange={() => select(row.id)}
                  />
                  {row.key} · {row.summary}
                </label>
              ))}
            </fieldset>
          ) : (
            <p>{t('noRequests')}</p>
          )}
          <More list={choices} />
        </>
      )}
    </Editor>
  )
}

function CloseIncident({ incident, close }: ActionProps) {
  const t = useText(incidentText)
  const save = useIncidentAction(incident, close)
  return (
    <Editor
      title={t('closeIncident')}
      save={save}
      send={t('closeIncident')}
      close={close}
      ready={canCloseIncident(incident)}
      confirm
      submit={() => save.send('close')}
    >
      <strong>
        {incident.issue.key} · {incident.issue.summary}
      </strong>
      <p>{t('closeHint')}</p>
    </Editor>
  )
}

export function IncidentActions({ form, ...props }: Props & { form: IncidentForm }) {
  switch (form) {
    case 'review':
      return <Review {...props} />
    case 'requests':
      return <LinkRequest {...props} />
    case 'updates':
      return <NotifyCustomers {...props} />
    case 'actions':
      return <Action {...props} />
    case 'close':
      return <CloseIncident {...props} />
  }
}
