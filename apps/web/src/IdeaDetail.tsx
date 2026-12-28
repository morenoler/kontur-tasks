import { DateSpan } from './DayStamp'
import { useState, type FormEvent } from 'react'
import { Pencil, ThumbsUp, Unlink, Send } from 'lucide-react'
import type { DiscoveryConfig } from '../../../packages/contracts/src/discovery.js'
import type { Idea, IdeaEvent, IdeaLink } from '../../../packages/contracts/src/ideas.js'
import { ideaTransitions, type IdeaStage } from '../../../packages/contracts/src/discovery-options.js'
import { failure } from './identity'
import { useLocale, useText } from './locale'
import { useCommand, usePages, useSite } from './work-context'
import { Dialog, More, Problem, Submit } from './ui'
import { Loading } from './frame'
import { SelectField, useServiceQuery, useServiceTime } from './service-common'
import {
  Conflict,
  Decimal,
  LinkPicker,
  Paragraph,
  SaveProblem,
  StagePill,
  useDiscoveryRefresh,
} from './DiscoveryControls'
import { discoveryText } from './discovery-text'
import { decimalText } from './display-format'
import { ideaPath } from './discovery-model'
import { instantValue } from './field-model'
import { RiceDetails } from './IdeaLayouts'
import IdeaEditor from './IdeaEditor'
import IdeaDelivery from './IdeaDelivery'
import IdeaFeedback from './IdeaFeedback'

type ActionProps = { item: Idea; config: DiscoveryConfig }
function StageForm({ item }: { item: Idea }) {
  const t = useText(discoveryText)
  const {
    session: { user },
  } = useSite()
  const refresh = useDiscoveryRefresh()
  const [stage, choose] = useState<IdeaStage | ''>('')
  const [reason, setReason] = useState('')
  const [actual, measure] = useState('')
  const [date, setDate] = useState('')
  const save = useCommand<Idea>(async () => {
    choose('')
    setReason('')
    measure('')
    setDate('')
    await refresh()
  })
  const stages = ideaTransitions[item.stage]
  const instant = instantValue(date, user.timezone)
  if (!stages.length) return null
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!stage || save.isPending) return
    const body = {
      stage,
      ...(stage === 'REJECTED' && { rejection_reason: reason.trim() }),
      ...(stage === 'MEASURED' && { actual: Number(actual), measured_at: instant }),
    }
    save.mutate({ path: ideaPath(item.id), options: { method: 'PATCH', version: item.version, body } })
  }
  return (
    <form className="svc-form svc-group" onSubmit={submit}>
      <SelectField
        label={t('next')}
        value={stage}
        onChange={(value) => {
          choose(value as IdeaStage)
          save.reset()
        }}
        required
      >
        <option value="">{t('choose')}</option>
        {stages.map((value) => (
          <option key={value} value={value}>
            {t(value)}
          </option>
        ))}
      </SelectField>
      {stage === 'REJECTED' && (
        <Paragraph label={t('decline')} value={reason} onChange={setReason} maxLength={4000} />
      )}
      {stage === 'MEASURED' && (
        <>
          <Decimal label={t('actual')} value={actual} onChange={measure} required />
          <label className="field">
            {t('measured')}
            <input
              className="control"
              type="datetime-local"
              aria-label={t('measured')}
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            <span className="field-hint">{user.timezone}</span>
            {date && !instant && (
              <span role="alert" className="field-error">
                {t('invalid')}
              </span>
            )}
          </label>
        </>
      )}
      {save.isError && <SaveProblem error={save.error} />}
      {stage && (
        <Submit busy={save.isPending} disabled={stage === 'MEASURED' && !instant}>
          {t('change')}
        </Submit>
      )}
    </form>
  )
}

function Overview({ item, config }: ActionProps) {
  const t = useText(discoveryText)
  const { locale } = useLocale()
  const time = useServiceTime()
  const dates = item.start_date || item.end_date
  return (
    <section className="svc-stack">
      <p className="small muted">
        {item.project_key} · {item.type_name} · {item.owner?.name ?? t('unavailable')}
      </p>
      {(['problem', 'hypothesis', 'expected_effect'] as const).map((key) => (
        <div key={key}>
          <h3>{t(key)}</h3>
          <p className="svc-text">{item[key]}</p>
        </div>
      ))}
      <div className="svc-group idea-outcome">
        <h3>{item.metric}</h3>
        <div className="grid-pair">
          <div>
            <span className="muted small">{t('target')}</span>
            <strong>{item.target.toLocaleString(locale, { maximumFractionDigits: 6 })}</strong>
          </div>
          <div>
            <span className="muted small">{t('actual')}</span>
            <strong>{item.actual?.toLocaleString(locale, { maximumFractionDigits: 6 }) ?? '—'}</strong>
          </div>
        </div>
        {item.measured_at && (
          <p className="small">
            {t('measured')} · {time(item.measured_at)}
          </p>
        )}
      </div>
      {item.rejection_reason && (
        <p className="note">
          {t('decline')} · {item.rejection_reason}
        </p>
      )}
      {config.can_edit && <StageForm key={item.stage} item={item} />}
      <div className="svc-stack bordered">
        <div className="svc-between">
          <h3>
            {t('rice')} · {decimalText(item.rice_display, locale)}
          </h3>
          <span className="small">
            {t('rank')} {item.rank_value}
          </span>
        </div>
        <RiceDetails item={item} />
        <span className="muted small">{t('formula')}</span>
        {dates && (
          <p>
            <DateSpan start={item.start_date} end={item.end_date} empty="…" />
          </p>
        )}
      </div>
      {config.fields.length > 0 && (
        <dl className="idea-fields">
          {config.fields.map((f) => {
            const value = item.fields[f.key]
            return (
              <div key={f.key}>
                <dt>{f.name}</dt>
                <dd>{typeof value === 'boolean' ? t(value ? 'yes' : 'no') : (value ?? '—')}</dd>
              </div>
            )
          })}
        </dl>
      )}
    </section>
  )
}

function Activity({ item, config }: ActionProps) {
  const t = useText(discoveryText)
  const format = useServiceTime()
  const refresh = useDiscoveryRefresh()
  const root = ideaPath(item.id)
  const events = usePages<IdeaEvent>(root + '/events', true, () => 30000)
  const [body, setBody] = useState('')
  const [kind, setKind] = useState('COMMENT')
  const send = useCommand(async () => {
    setBody('')
    await refresh()
  })
  function submit(version: number) {
    if (!body.trim() || send.isPending) return
    send.mutate({
      path: root + '/notes',
      options: { method: 'POST', version, body: { kind, body: body.trim() } },
    })
  }
  return (
    <section className="svc-stack">
      {config.can_contribute && (
        <form
          className="svc-form svc-group"
          onSubmit={(e) => {
            e.preventDefault()
            submit(item.version)
          }}
        >
          <SelectField label={t('kind')} value={kind} onChange={setKind}>
            <option value="COMMENT">{t('COMMENT')}</option>
            <option value="OBSERVATION">{t('OBSERVATION')}</option>
          </SelectField>
          <Paragraph label={t('message')} value={body} onChange={setBody} />
          {send.isError &&
            (failure(send.error).status === 412 ? (
              <Conflict
                id={item.id}
                compare={(fresh) => (
                  <p>
                    {fresh.title} · {t(fresh.stage)}
                  </p>
                )}
                retry={(fresh) => submit(fresh.version)}
              />
            ) : (
              <SaveProblem error={send.error} />
            ))}
          <Submit busy={send.isPending} icon={Send} disabled={!body.trim()}>
            {t('add')}
          </Submit>
        </form>
      )}
      {events.isError ? (
        <Problem reason={events.error} />
      ) : events.isPending ? (
        <Loading />
      ) : (
        events.items.map((e) => (
          <article key={e.id} className="idea-event">
            <span className="muted small">
              {e.actor?.name ?? t('unavailable')} · {format(e.created_at)}
            </span>
            <strong>
              {t(e.action)}
              {e.action === 'stage_changed' ? ' · ' + t(e.stage) : ''}
            </strong>
            {e.body && <p className="svc-text">{e.body}</p>}
          </article>
        ))
      )}
      <More list={events} />
    </section>
  )
}

function Solutions({ item, config, open }: { open: (id: string) => void } & ActionProps) {
  const t = useText(discoveryText)
  const root = ideaPath(item.id) + '/links'
  const links = usePages<IdeaLink>(root)
  const save = useCommand(useDiscoveryRefresh())
  return (
    <section className="svc-stack">
      {config.can_edit && (
        <LinkPicker
          project={item.project_id}
          skip={[item.id, ...links.items.map((l) => l.id)]}
          onLink={(id) =>
            save.mutate({
              path: root,
              options: { method: 'POST', body: { solution_id: id }, version: item.version },
            })
          }
          busy={save.isPending}
        />
      )}
      {save.isError && <SaveProblem error={save.error} />}
      {links.isError ? (
        <Problem reason={links.error} />
      ) : links.isPending ? (
        <Loading />
      ) : !links.items.length ? (
        <p>{t('none')}</p>
      ) : (
        links.items.map((link) => (
          <div key={link.id} className="svc-between idea-relation">
            <div>
              <p className="small muted">
                {t(link.direction)} · {t(link.stage)}
              </p>
              <button className="idea-link" type="button" onClick={() => open(link.id)}>
                {link.title}
              </button>
            </div>
            {config.can_edit && link.direction === 'SOLUTION' && (
              <button
                type="button"
                className="button compact"
                disabled={save.isPending}
                onClick={() =>
                  save.mutate({
                    path: root + '/' + link.id,
                    options: { method: 'DELETE', version: item.version },
                  })
                }
              >
                <Unlink size={14} aria-hidden />
                {t('unlink')}
              </button>
            )}
          </div>
        ))
      )}
      <More list={links} />
    </section>
  )
}

const tabs = ['details', 'delivery', 'feedback', 'relations', 'discuss'] as const
export default function IdeaDetail({
  id,
  config,
  close,
  open,
}: {
  id: string
  config: DiscoveryConfig
  close: () => void
  open: (id: string) => void
}) {
  const t = useText(discoveryText)
  const [tab, select] = useState<(typeof tabs)[number]>('details')
  const [edit, setEdit] = useState<Idea>()
  const query = useServiceQuery<Idea>(ideaPath(id), true, 30000)
  const vote = useCommand(useDiscoveryRefresh())
  const item = query.data
  if (query.isError || !item || item.project_id !== config.project_id)
    return (
      <Dialog title={t('ideas')} onClose={close}>
        {query.isPending ? <Loading /> : <Problem reason={query.error ?? { status: 404 }} />}
      </Dialog>
    )
  if (edit && config.can_edit)
    return (
      <IdeaEditor
        config={config}
        original={edit}
        close={() => setEdit(undefined)}
        saved={() => setEdit(undefined)}
      />
    )
  return (
    <Dialog title={item.title} onClose={close} size="drawer">
      <div className="svc-form svc-stack idea-detail">
        <div className="svc-between">
          <StagePill stage={item.stage} />
          <div className="svc-actions">
            {config.can_contribute ? (
              <button
                type="button"
                className="button compact"
                aria-pressed={item.voted}
                disabled={vote.isPending}
                onClick={() =>
                  vote.mutate({
                    path: ideaPath(id) + '/vote',
                    options: { method: 'PUT', version: item.version, body: { voted: !item.voted } },
                  })
                }
              >
                <ThumbsUp size={14} aria-hidden />
                {t(item.voted ? 'unvote' : 'vote')} · {item.votes}
              </button>
            ) : (
              <span>
                {t('votes')} {item.votes}
              </span>
            )}
            {config.can_edit && (
              <button type="button" className="button compact" onClick={() => setEdit(item)}>
                <Pencil size={14} aria-hidden />
                {t('edit')}
              </button>
            )}
          </div>
        </div>
        {vote.isError && <Problem reason={vote.error} retry={() => void query.refetch()} />}
        <div className="svc-actions idea-tabs">
          {tabs.map((key) => (
            <button
              type="button"
              className="button compact"
              key={key}
              aria-pressed={tab === key}
              onClick={() => select(key)}
            >
              {t(key)}
            </button>
          ))}
        </div>
        {tab === 'details' ? (
          <Overview item={item} config={config} />
        ) : tab === 'discuss' ? (
          <Activity item={item} config={config} />
        ) : tab === 'feedback' ? (
          <IdeaFeedback item={item} canEdit={config.can_edit} />
        ) : tab === 'delivery' ? (
          <IdeaDelivery item={item} canEdit={config.can_edit} />
        ) : (
          <Solutions item={item} config={config} open={open} />
        )}
      </div>
    </Dialog>
  )
}
