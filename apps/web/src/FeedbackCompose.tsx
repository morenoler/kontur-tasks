import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import type {
  FeedbackItem,
  FeedbackSummary,
  FeedbackReceipt,
} from '../../../packages/contracts/src/feedback.js'
import { useText } from './locale'
import { useCommand, usePages } from './work-context'
import { InputField, SelectField, useServiceQuery } from './service-common'
import { Cancel, Dialog, More, Problem, Submit } from './ui'
import { Loading } from './frame'
import { failure } from './identity'
import { Decimal, useDiscoveryRefresh } from './DiscoveryControls'
import { feedbackText } from './feedback-text'
import { inboxPath, itemPath, fragmentBounds, quote, fragmentKey, type Fragment } from './feedback-model'

function QuoteEditor({
  item,
  parts,
  add,
}: {
  item: FeedbackItem
  parts: Fragment[]
  add: (part: Fragment) => void
}) {
  const t = useText(feedbackText)
  const [from, startAt] = useState('0')
  const [until, endAt] = useState(String(Array.from(item.body).length))
  const start = from === '' ? -1 : Number(from),
    end = until === '' ? -1 : Number(until)
  const preview = quote(item.body, start, end)
  const part = { item_id: item.id, revision: item.revision, start, end }
  const duplicate = parts.some((v) => fragmentKey(v) === fragmentKey(part))
  return (
    <div className="svc-stack">
      <div className="small muted">
        {item.source.name} · {item.external_key} · {t('revision')} {item.revision}
      </div>
      <label className="field">
        {t('body')}
        <textarea
          className="control"
          rows={5}
          aria-label={t('body')}
          readOnly
          value={item.body}
          onSelect={(e) => {
            const { selectionStart, selectionEnd } = e.currentTarget
            const selected = fragmentBounds(item.body, selectionStart, selectionEnd)
            if (selected) {
              startAt(String(selected.start))
              endAt(String(selected.end))
            }
          }}
        />
      </label>
      <p className="small muted">{t('excerptHint')}</p>
      <div className="grid-pair">
        <Decimal label={t('start')} value={from} min={0} step={1} onChange={startAt} />
        <Decimal label={t('end')} value={until} min={1} step={1} onChange={endAt} />
      </div>
      {preview.trim() ? (
        <div className="svc-stack">
          <strong>{t('excerptPreview')}</strong>
          <blockquote className="feedback-quote">{preview}</blockquote>
        </div>
      ) : (
        <p role="alert">{t('wrongExcerpt')}</p>
      )}
      {duplicate && <p className="small muted">{t('duplicate')}</p>}
      <button
        type="button"
        className="button"
        disabled={!preview.trim() || duplicate || parts.length >= 30}
        onClick={() => add(part)}
      >
        <Plus size={16} aria-hidden />
        {t('addExcerpt')}
      </button>
    </div>
  )
}

function PendingQuote({ part, remove, index }: { part: Fragment; remove: () => void; index: number }) {
  const t = useText(feedbackText)
  const { data, isError, isPending } = useServiceQuery<FeedbackItem>(itemPath(part.item_id), true, 30000)
  return (
    <li className="svc-between">
      {isPending ? (
        <Loading />
      ) : isError || !data || data.revision !== part.revision ? (
        <p role="alert">{t('invalidExcerpt')}</p>
      ) : (
        <div>
          <span className="small muted">
            {data.source.name} · {data.author} · {data.external_key}
          </span>
          <blockquote className="feedback-quote">{quote(data.body, part.start, part.end)}</blockquote>
        </div>
      )}
      <button
        type="button"
        className="button compact"
        onClick={remove}
        aria-label={t('remove') + ' · ' + (index + 1)}
      >
        <X size={14} aria-hidden />
        {t('remove')}
      </button>
    </li>
  )
}

export default function FeedbackCompose({
  project,
  initial,
  close,
  saved,
}: {
  project: string
  initial?: string
  close: () => void
  saved: (id: string) => void
}) {
  const t = useText(feedbackText)
  const inbox = usePages<FeedbackSummary>(inboxPath(project) + '/items?limit=100')
  const [title, name] = useState('')
  const [parts, update] = useState<Fragment[]>([])
  const [id, choose] = useState(initial ?? '')
  const query = useServiceQuery<FeedbackItem>(itemPath(id), !!id, 30000)
  const item = query.data?.project_id === project ? query.data : undefined
  const refresh = useDiscoveryRefresh()
  const save = useCommand<FeedbackReceipt>(async (row) => {
    await refresh()
    saved(row.id)
  })
  const missing = item && !inbox.items.some((i) => i.id === id)
  const canSave = title.trim() && parts.length > 0
  return (
    <Dialog title={t('createSignal')} size="wide" busy={save.isPending} onClose={close}>
      <form
        className="dialog-form svc-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (canSave && !save.isPending)
            save.mutate({
              path: '/feedback/signals',
              options: {
                method: 'POST',
                body: { project_id: project, title: title.trim(), excerpts: parts },
              },
            })
        }}
      >
        <InputField required focus label={t('title')} value={title} onChange={name} maxLength={255} />
        <section className="svc-group svc-stack">
          <SelectField label={t('item')} value={id} onChange={choose}>
            <option value="">{t('choose')}</option>
            {missing && (
              <option value={id}>
                {item.source.name} · {item.external_key} · {item.author}
              </option>
            )}
            {inbox.items.map((row) => (
              <option key={row.id} value={row.id}>
                {row.source.name} · {row.external_key} · {row.author}
              </option>
            ))}
          </SelectField>
          {inbox.isError && <Problem reason={inbox.error} retry={() => void inbox.refetch()} />}
          <More list={inbox} />
          {id &&
            (query.isPending ? (
              <Loading />
            ) : query.isError || !item ? (
              <Problem reason={query.error ?? { status: 404 }} retry={() => void query.refetch()} />
            ) : (
              <QuoteEditor
                key={item.id + '-' + item.revision}
                item={item}
                parts={parts}
                add={(part) => {
                  update([...parts, part])
                  save.reset()
                }}
              />
            ))}
        </section>
        <h3>
          {t('excerpts')} · {parts.length} / 30
        </h3>
        <ol className="feedback-rows">
          {parts.map((part, index) => (
            <PendingQuote
              key={fragmentKey(part)}
              part={part}
              index={index}
              remove={() => {
                update(parts.filter((p) => p !== part))
                save.reset()
              }}
            />
          ))}
        </ol>
        {save.isError && (
          <Problem reason={save.error}>
            {[404, 412].includes(failure(save.error).status ?? 0) ? t('invalidExcerpt') : undefined}
          </Problem>
        )}
        <div className="dialog-actions">
          <Cancel disabled={save.isPending} onClick={close} />
          <Submit busy={save.isPending} disabled={!canSave}>
            {t('createSignal')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
