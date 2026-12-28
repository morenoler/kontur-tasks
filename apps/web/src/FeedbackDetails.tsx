import { useState } from 'react'
import { FilePenLine, LockKeyhole, MessageSquareQuote, Users } from 'lucide-react'
import type { FeedbackItem, FeedbackReceipt } from '../../../packages/contracts/src/feedback.js'
import { useText } from './locale'
import { useCommand, useRefreshAccess, useSite } from './work-context'
import { useServiceQuery, useServiceTime } from './service-common'
import { Cancel, Dialog, Problem } from './ui'
import { Loading } from './frame'
import { failure } from './identity'
import { Audience, Names } from './FeedbackFields'
import { FeedbackConflict } from './FeedbackConflict'
import FeedbackImport from './FeedbackImport'
import { feedbackText } from './feedback-text'
import { itemPath } from './feedback-model'

type EditProps = { original: FeedbackItem; close: () => void; done: () => void }
function EditAudience({ original, close, done }: EditProps) {
  const t = useText(feedbackText)
  const { notify } = useSite()
  const refresh = useRefreshAccess()
  const [readers, change] = useState(original.readers)
  const [review, choose] = useState<'open' | 'close'>()
  const withdraw = review === 'close'
  const back = () => {
    choose(undefined)
    save.reset()
  }
  const save = useCommand<FeedbackReceipt>(async () => {
    done()
    await refresh()
    notify(t('updated'))
  })
  function submit(version = original.version) {
    if (save.isPending || !review) return
    save.mutate({
      path: itemPath(original.id) + '/audience',
      options: {
        method: 'PUT',
        version,
        body: { confirmed: !withdraw, readers: withdraw ? [] : readers.map((r) => r.id) },
      },
    })
  }
  const conflict = failure(save.error).status === 412
  return (
    <Dialog
      title={t(review ? (withdraw ? 'withdraw' : 'confirmReaders') : 'audience')}
      busy={save.isPending}
      onClose={review ? back : close}
    >
      <div className="dialog-form svc-form">
        <strong>
          {original.source.name} · {original.external_key} · {t('revision')} {original.revision}
        </strong>
        <p>
          {original.author} · {original.organization}
        </p>
        <blockquote className="feedback-quote">{original.body}</blockquote>
        {review ? (
          <div className="svc-stack">
            <h3>
              {t('previous')} · {1 + (original.approved_at ? original.readers.length : 0)}
            </h3>
            <Names owner={original.source.owner} people={original.approved_at ? original.readers : []} />
            <h3>
              {t('newAudience')} · {1 + (withdraw ? 0 : readers.length)}
            </h3>
            <Names owner={original.source.owner} people={withdraw ? [] : readers} />
            <p>{t(withdraw ? 'withdrawHint' : 'confirmHint')}</p>
          </div>
        ) : (
          <>
            <p>{t('approvedHint')}</p>
            <Audience source={original.source} readers={readers} change={change} />
          </>
        )}
        {conflict ? (
          <FeedbackConflict id={original.id} retry={submit} />
        ) : (
          save.isError && <Problem reason={save.error} />
        )}
        <div className="dialog-actions">
          {review ? (
            <>
              <Cancel onClick={back} disabled={save.isPending} />
              {!conflict && (
                <button
                  className={'button ' + (withdraw ? 'danger' : 'primary')}
                  type="button"
                  disabled={save.isPending}
                  onClick={() => submit()}
                >
                  {t('confirm')}
                </button>
              )}
            </>
          ) : (
            <>
              {original.approved_at && (
                <button type="button" className="button danger" onClick={() => choose('close')}>
                  {t('withdraw')}
                </button>
              )}
              <Cancel onClick={close} />
              <button
                type="button"
                className="button primary"
                disabled={!readers.length}
                onClick={() => choose('open')}
              >
                {t('confirmReaders')}
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  )
}

export function AccessLabel({ approved }: { approved: string | null }) {
  const t = useText(feedbackText)
  const Icon = approved ? Users : LockKeyhole
  return (
    <span className={'feedback-status' + (approved ? ' is-open' : '')}>
      <Icon size={14} aria-hidden />
      {t(approved ? 'SHARED' : 'PRIVATE')}
    </span>
  )
}

export default function FeedbackDetails({
  id,
  project,
  canEdit,
  close,
  compose,
}: {
  id: string
  project: string
  canEdit: boolean
  close: () => void
  compose: (id: string) => void
}) {
  const t = useText(feedbackText)
  const time = useServiceTime()
  const query = useServiceQuery<FeedbackItem>(itemPath(id), true, 30000)
  const [editing, show] = useState<{ item: FeedbackItem; view: 'readers' | 'text' }>()
  const item = query.data
  const back = () => show(undefined)
  const done = () => {
    back()
    close()
  }
  if (query.isError || !item || item.project_id !== project)
    return (
      <Dialog title={t('item')} onClose={close}>
        {query.isPending ? (
          <Loading />
        ) : (
          <Problem reason={query.error ?? { status: 404 }} retry={() => void query.refetch()} />
        )}
      </Dialog>
    )
  if (editing && item.can_manage)
    return editing.view === 'text' ? (
      <FeedbackImport project={project} original={editing.item} close={back} saved={done} />
    ) : (
      <EditAudience original={editing.item} close={back} done={done} />
    )
  return (
    <Dialog title={item.source.name + ' · ' + item.external_key} size="drawer" onClose={close}>
      <div className="svc-stack svc-form feedback-info">
        <div className="svc-between">
          <AccessLabel approved={item.approved_at} />
          <span className="muted small">
            {t('revision')} {item.revision} · {time(item.occurred_at)}
          </span>
        </div>
        <div className="grid-pair">
          <div>
            <h3>{item.author}</h3>
            <span className="small muted">{item.customer_id}</span>
          </div>
          <div>
            <h3>{item.organization}</h3>
            <span className="small muted">{item.organization_id}</span>
          </div>
        </div>
        <blockquote className="feedback-quote">{item.body}</blockquote>
        {canEdit && (
          <button type="button" className="button primary" onClick={() => compose(id)}>
            <MessageSquareQuote aria-hidden size={16} />
            {t('createSignal')}
          </button>
        )}
        {item.can_manage && (
          <section className="svc-group svc-stack">
            <h3>{t(item.approved_at ? 'active' : 'requested')}</h3>
            <Names owner={item.source.owner} people={item.readers} />
            <p className="small muted">{t(item.approved_at ? 'approvedHint' : 'approvalHint')}</p>
            <div className="svc-actions">
              <button type="button" className="button" onClick={() => show({ item, view: 'readers' })}>
                <Users size={16} aria-hidden />
                {t('audience')}
              </button>
              <button type="button" className="button" onClick={() => show({ item, view: 'text' })}>
                <FilePenLine size={16} aria-hidden />
                {t('newRevision')}
              </button>
            </div>
          </section>
        )}
      </div>
    </Dialog>
  )
}
