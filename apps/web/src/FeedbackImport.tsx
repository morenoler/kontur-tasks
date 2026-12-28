import { useState, type FormEvent } from 'react'
import type { Person } from '../../../packages/contracts/src/types.js'
import type {
  FeedbackItem,
  FeedbackReceipt,
  FeedbackSource,
  FeedbackRevision,
} from '../../../packages/contracts/src/feedback.js'
import { instantValue, localMinute } from './field-model'
import { failure } from './identity'
import { useText } from './locale'
import { useCommand, useRefreshAccess, useSite, usePages } from './work-context'
import { InputField, SelectField } from './service-common'
import { Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { Paragraph, useDiscoveryRefresh } from './DiscoveryControls'
import { feedbackText } from './feedback-text'
import { inboxPath, itemPath } from './feedback-model'
import { Audience, Names } from './FeedbackFields'
import { FeedbackConflict } from './FeedbackConflict'

type Props = {
  project: string
  initial?: FeedbackSource
  original?: FeedbackItem
  close: () => void
  saved: (id?: string) => void
}
export default function FeedbackImport({ project, initial, original, close, saved }: Props) {
  const t = useText(feedbackText)
  const {
    session: { user },
    notify,
  } = useSite()
  const refresh = useDiscoveryRefresh()
  const access = useRefreshAccess()
  const [review, preview] = useState(false)
  const sources = usePages<FeedbackSource>(inboxPath(project) + '/sources?limit=100', !original)
  const [sourceId, choose] = useState(original?.source.id ?? initial?.id ?? '')
  const source =
    original?.source ??
    sources.items.find((s) => s.id === sourceId) ??
    (initial?.id === sourceId ? initial : undefined)
  const [readers, change] = useState<Person[]>(original?.readers ?? [])
  const [draft, update] = useState(() => ({
    external_key: original?.external_key ?? '',
    customer_id: original?.customer_id ?? '',
    author: original?.author ?? '',
    organization_id: original?.organization_id ?? '',
    organization: original?.organization ?? '',
    received: localMinute(original?.occurred_at ?? new Date().toISOString(), user.timezone),
    body: original?.body ?? '',
  }))
  const set = (key: keyof typeof draft) => (value: string) => update((prev) => ({ ...prev, [key]: value }))
  const valid = Object.values(draft).every((value) => value.trim())
  const instant =
    original && draft.received === localMinute(original.occurred_at, user.timezone)
      ? original.occurred_at
      : instantValue(draft.received, user.timezone)
  const save = useCommand<FeedbackReceipt>(async (item) => {
    if (original) await access()
    else await refresh()
    notify(t(original ? 'updated' : 'recorded'))
    saved(source?.owner?.id === user.id ? item.id : undefined)
  })
  function submit(version = original?.version) {
    if (!valid || !source?.owner || !instant || save.isPending) return
    const { body, author, organization, organization_id, customer_id, external_key } = draft
    const revision: FeedbackRevision = {
      author,
      organization,
      organization_id,
      customer_id,
      body,
      occurred_at: instant,
      readers: readers.map((p) => p.id),
    }
    if (original)
      save.mutate({ path: itemPath(original.id), options: { method: 'PUT', body: revision, version } })
    else
      save.mutate({
        path: inboxPath(project) + '/items',
        options: { method: 'POST', body: { ...revision, source_id: source.id, external_key } },
      })
  }
  function send(event: FormEvent) {
    event.preventDefault()
    if (conflict) return
    if (review) submit()
    else preview(true)
  }
  const back = () => {
    preview(false)
    save.reset()
  }
  const conflict = original && failure(save.error).status === 412
  return (
    <Dialog
      title={t(original ? 'newRevision' : 'import')}
      size="wide"
      busy={save.isPending}
      onClose={review ? back : close}
    >
      <form
        className="dialog-form svc-form"
        onSubmit={send}
        onKeyDown={review ? requireConfirmation : undefined}
      >
        {review && source ? (
          <section className="svc-stack">
            <h3>
              {source.name} · {draft.external_key}
            </h3>
            <p>
              {draft.author} · {draft.organization}
            </p>
            <blockquote className="feedback-quote">{draft.body}</blockquote>
            {original && (
              <>
                <p role="alert">{t('revisionHint')}</p>
                <h3>{t('previous')}</h3>
                <Names owner={source.owner} people={original.approved_at ? original.readers : []} />
              </>
            )}
            <h3>
              {t('requested')} · {readers.length}
            </h3>
            <Names owner={source.owner} people={readers} />
            <p>{t('approvalHint')}</p>
          </section>
        ) : (
          <>
            {original ? (
              <p>
                {original.source.name} · {original.external_key}
              </p>
            ) : (
              <>
                <div className="grid-pair">
                  <SelectField
                    label={t('source')}
                    value={sourceId}
                    required
                    onChange={(value) => {
                      choose(value)
                      change([])
                    }}
                  >
                    <option value="">{t('choose')}</option>
                    {initial && !sources.items.some((s) => s.id === initial.id) && (
                      <option value={initial.id}>{initial.name}</option>
                    )}
                    {sources.items.map((s) => (
                      <option key={s.id} value={s.id} disabled={!s.owner}>
                        {s.name} · {s.owner?.name ?? t('unavailable')}
                      </option>
                    ))}
                  </SelectField>
                  <InputField
                    focus
                    label={t('external')}
                    required
                    maxLength={255}
                    value={draft.external_key}
                    onChange={set('external_key')}
                  />
                </div>
                {sources.isError && <Problem reason={sources.error} retry={() => void sources.refetch()} />}
                <More list={sources} />
              </>
            )}
            <div className="grid-pair">
              <InputField
                label={t('author')}
                required
                maxLength={255}
                value={draft.author}
                onChange={set('author')}
              />
              <InputField
                label={t('customer')}
                required
                maxLength={160}
                value={draft.customer_id}
                onChange={set('customer_id')}
              />
              <InputField
                label={t('company')}
                required
                maxLength={255}
                value={draft.organization}
                onChange={set('organization')}
              />
              <InputField
                label={t('companyId')}
                required
                maxLength={160}
                value={draft.organization_id}
                onChange={set('organization_id')}
              />
            </div>
            <label className="field">
              {t('received')}
              <input
                type="datetime-local"
                className="control"
                required
                aria-label={t('received')}
                value={draft.received}
                onChange={(e) => set('received')(e.target.value)}
              />
              <span className="field-hint">{user.timezone}</span>
              {draft.received && !instant && (
                <span className="field-error" role="alert">
                  {t('invalidTime')}
                </span>
              )}
            </label>
            <Paragraph label={t('body')} value={draft.body} maxLength={32000} onChange={set('body')} />
            {source && <Audience source={source} readers={readers} change={change} />}
            <p className="muted small">{t(original ? 'revisionHint' : 'approvalHint')}</p>
          </>
        )}
        {conflict ? (
          <FeedbackConflict id={original.id} retry={submit} />
        ) : (
          save.isError && (
            <Problem reason={save.error}>
              {failure(save.error).status === 409 ? t('collision') : undefined}
            </Problem>
          )
        )}
        <div className="dialog-actions">
          {review ? (
            <button className="button" type="button" onClick={back} disabled={save.isPending}>
              {t('edit')}
            </button>
          ) : (
            <Cancel onClick={close} disabled={save.isPending} />
          )}
          {!conflict && (
            <Submit busy={save.isPending} disabled={!valid || !source?.owner || !instant}>
              {t(review ? (original ? 'revise' : 'import') : 'review')}
            </Submit>
          )}
        </div>
      </form>
    </Dialog>
  )
}
